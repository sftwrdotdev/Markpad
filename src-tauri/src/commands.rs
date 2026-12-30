//! Every `#[tauri::command]` the frontend can `invoke`, plus the blocking
//! helpers they run on the pool.

use crate::fs_safety::{
    atomic_write, canonical_identity, encode_text, ensure_path_within_root, read_to_string_lossy,
    resolve_image_directory, safe_path_component,
};
use crate::markdown::{build_markdown_preview, convert_markdown_with, outline, Outline};
use crate::window_runtime::{self, WatcherState};
use std::fs;
use std::path::Path;
use tauri::{AppHandle, Manager};

const MAX_VSIX_DOWNLOAD_BYTES: usize = 20 * 1024 * 1024;
const MAX_VSIX_ENTRIES: usize = 10_000;
const MAX_VSIX_UNCOMPRESSED_BYTES: u64 = 100 * 1024 * 1024;
const MAX_THEME_JSON_BYTES: u64 = 2 * 1024 * 1024;
const VSIX_CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
const VSIX_REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// Runs `f` on the blocking pool. A panicked task reports its `JoinError` text.
pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .unwrap_or_else(|e| Err(e.to_string()))
}

/// Reads a VSIX entry as text under a hard byte ceiling.
///
/// The `size()` checks elsewhere use the size the archive *declares* in its
/// central directory, which a hostile file is free to understate — the zip
/// reader only bounds the *compressed* stream, so a small entry claiming to
/// be 1 KB can still inflate without limit. Reading through `take` makes the
/// ceiling apply to the bytes actually produced.
fn read_zip_entry_to_string<R: std::io::Read>(entry: R, limit: u64) -> Result<String, String> {
    use std::io::Read;
    let mut text = String::new();
    entry
        .take(limit + 1)
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    if text.len() as u64 > limit {
        return Err("VSIX entry exceeds the allowed size".to_string());
    }
    Ok(text)
}

fn validate_vsix_archive_limits<R: std::io::Read + std::io::Seek>(
    archive: &mut zip::ZipArchive<R>,
) -> Result<(), String> {
    if archive.len() > MAX_VSIX_ENTRIES {
        return Err("VSIX contains too many files".to_string());
    }

    let mut total_size = 0_u64;
    for index in 0..archive.len() {
        let file = archive.by_index(index).map_err(|e| e.to_string())?;
        total_size = total_size
            .checked_add(file.size())
            .ok_or("VSIX uncompressed size overflow")?;
        if total_size > MAX_VSIX_UNCOMPRESSED_BYTES {
            return Err("VSIX expands beyond the allowed size".to_string());
        }
    }
    Ok(())
}

/// Returns `(content, is_full, lossy, encoding)`. See `DecodedText`: the
/// frontend refuses to write a `lossy` buffer back over its file, and saves a
/// faithful one as the `encoding` it came in.
#[tauri::command]
#[specta::specta]
pub async fn open_markdown_preview(
    path: String,
    max_bytes: usize,
) -> Result<(String, bool, bool, String), String> {
    blocking(move || {
        crate::asset_protocol::trust_document_host(&path);
        let preview = build_markdown_preview(Path::new(&path), max_bytes)?;
        Ok((
            preview.content,
            preview.is_full,
            preview.lossy,
            preview.encoding,
        ))
    })
    .await
}

/// `front_matter_lines` is how many leading lines are front matter, which the
/// frontend decides (`frontMatterFenceLines`); the same for the one below.
/// Off the main thread like `markdown_semantic_spans`: Monaco asks on every edit.
#[tauri::command]
#[specta::specta]
pub async fn markdown_outline(
    markdown: String,
    front_matter_lines: usize,
) -> Result<Outline, String> {
    blocking(move || Ok(outline(&markdown, front_matter_lines))).await
}

/// The ranges the editor should colour, from the same parse the preview uses.
///
/// Off the main thread like `render_markdown`: measured at 0.7 ms for a 500-line
/// document and 24 ms for a 1.7 MB one, which is small but not nothing, and
/// Monaco asks for this on every edit.
#[tauri::command]
#[specta::specta]
pub async fn markdown_semantic_spans(
    content: String,
    front_matter_lines: usize,
) -> Result<Vec<crate::semantic::SemanticSpan>, String> {
    blocking(move || {
        Ok(crate::semantic::semantic_spans(
            &content,
            front_matter_lines,
        ))
    })
    .await
}

/// `split_blocks`: the preview's form, with `BLOCK_SEPARATOR` between
/// top-level blocks. The export asks for the plain document.
#[tauri::command]
#[specta::specta]
pub async fn render_markdown(
    content: String,
    split_blocks: Option<bool>,
) -> Result<String, String> {
    blocking(move || {
        Ok(convert_markdown_with(
            &content,
            split_blocks.unwrap_or(false),
        ))
    })
    .await
}

/// Reads a file, with the fidelity of the decode and the encoding it was
/// decoded from: returns `(content, lossy, encoding)`. A caller that puts the
/// text into an EDITABLE buffer must carry BOTH onto the tab — `lossy` so the
/// first auto-save does not write U+FFFD over a file that could not be read,
/// and `encoding` so it does not write UTF-8 over one that could.
///
/// Async so a read from a slow volume (SMB, iCloud) waits on the blocking
/// pool, not on the main thread that every window shares.
#[tauri::command]
#[specta::specta]
pub async fn read_file_content_checked(path: String) -> Result<(String, bool, String), String> {
    blocking(move || {
        crate::asset_protocol::trust_document_host(&path);
        read_to_string_lossy(&path)
            .map(|decoded| (decoded.content, decoded.lossy, decoded.encoding))
            .map_err(|e| e.to_string())
    })
    .await
}

fn mime_type_for_export_path(path: &Path) -> Option<&'static str> {
    let mime = match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        Some("avif") => "image/avif",
        Some("tif") | Some("tiff") => "image/tiff",
        Some("heic") => "image/heic",
        Some("heif") => "image/heif",
        Some("jxl") => "image/jxl",
        _ => return None,
    };
    Some(mime)
}

fn file_bytes_to_data_url(mime_type: &str, bytes: &[u8]) -> String {
    use base64::{engine::general_purpose, Engine as _};
    format!(
        "data:{};base64,{}",
        mime_type,
        general_purpose::STANDARD.encode(bytes)
    )
}

#[tauri::command]
#[specta::specta]
pub async fn read_file_as_data_url(path: String) -> Result<String, String> {
    blocking(move || {
        // Only image types: the HTML export is the only caller, and inlining
        // whatever an `<img src>` names would embed `![](../../.ssh/id_rsa)`
        // in a file meant to be shared.
        let mime_type = mime_type_for_export_path(Path::new(&path))
            .ok_or_else(|| format!("not an image: {path}"))?;
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        Ok(file_bytes_to_data_url(mime_type, &bytes))
    })
    .await
}

/// Writes `content` to `path` as `encoding` — the label the file was decoded
/// from, so a legacy document is saved as the bytes it arrived as instead of
/// being silently converted to UTF-8 behind the user's back. Callers with text
/// Markpad generated itself (the HTML and SVG exports) pass `UTF-8`.
///
/// The label is not trusted: it makes a round trip through the frontend, and
/// `encode_text` rejects one it does not recognise rather than falling back to
/// a default that would write the wrong bytes.
///
/// Encoding happens BEFORE `atomic_write`, so a document with a character its
/// encoding cannot represent fails without the file being touched at all.
///
/// Async because `atomic_write` fsyncs twice (the file, then its directory).
/// On a network or removable volume that is seconds of blocking I/O, and on
/// the main thread it would stall every window until the save completes.
#[tauri::command]
#[specta::specta]
pub async fn save_file_content(
    path: String,
    content: String,
    encoding: String,
) -> Result<(), String> {
    blocking(move || {
        // As on read: a document saved to a share (Save As into
        // `\\host\share\`) resolves its relative images against that host.
        crate::asset_protocol::trust_document_host(&path);
        let bytes = encode_text(&content, &encoding)?;
        atomic_write(Path::new(&path), &bytes).map_err(|e| e.to_string())
    })
    .await
}

/// Resolve `path` to the identity the filesystem gives it — see
/// `canonical_identity` for what that folds and why the filesystem, rather
/// than a platform guess, is the thing being asked.
///
/// The frontend calls this once per path, when the path ENTERS the app, and
/// keeps the answer on the tab (`Tab.pathKey`). Comparisons themselves stay
/// synchronous string equality: `TabManager.claimPath` runs on every navigate
/// and cannot become async without turning six sync call sites into promises.
///
/// Async because `realpath` walks the path component by component and can hit
/// a network volume that is slow or unreachable.
#[tauri::command]
#[specta::specta]
pub async fn canonicalize_path(path: String) -> Result<String, String> {
    blocking(move || {
        canonical_identity(Path::new(&path))
            .map(|resolved| resolved.to_string_lossy().into_owned())
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn print_pdf(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(|error| error.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn export_pdf_windows(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::sync::mpsc::sync_channel;
        use std::time::Duration;
        use webview2_com::{
            Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment6, ICoreWebView2_7},
            PrintToPdfCompletedHandler,
        };
        use windows::core::{Interface, HSTRING};

        let (sender, receiver) = sync_channel(1);
        window
            .with_webview(move |platform_webview| unsafe {
                let result = (|| -> Result<(), String> {
                    let controller = platform_webview.controller();
                    let webview = controller
                        .CoreWebView2()
                        .map_err(|error| format!("failed to access WebView2: {error}"))?
                        .cast::<ICoreWebView2_7>()
                        .map_err(|error| {
                            format!("WebView2 runtime does not support PDF export: {error}")
                        })?;
                    let settings = platform_webview
                        .environment()
                        .cast::<ICoreWebView2Environment6>()
                        .map_err(|error| {
                            format!("WebView2 runtime does not support print settings: {error}")
                        })?
                        .CreatePrintSettings()
                        .map_err(|error| format!("failed to create PDF print settings: {error}"))?;

                    settings
                        .SetShouldPrintHeaderAndFooter(false)
                        .map_err(|error| {
                            format!("failed to disable PDF headers and footers: {error}")
                        })?;
                    settings
                        .SetShouldPrintBackgrounds(true)
                        .map_err(|error| format!("failed to enable PDF backgrounds: {error}"))?;

                    let callback_sender = sender.clone();
                    let completion =
                        PrintToPdfCompletedHandler::create(Box::new(move |status, succeeded| {
                            let result = status
                                .map_err(|error| format!("WebView2 PDF export failed: {error}"))
                                .and_then(|_| {
                                    succeeded.then_some(()).ok_or_else(|| {
                                        "WebView2 did not create the PDF file".to_string()
                                    })
                                });
                            let _ = callback_sender.send(result);
                            Ok(())
                        }));

                    webview
                        .PrintToPdf(&HSTRING::from(path), &settings, &completion)
                        .map_err(|error| format!("could not start PDF export: {error}"))
                })();

                if let Err(error) = result {
                    let _ = sender.send(Err(error));
                }
            })
            .map_err(|error| format!("failed to schedule PDF export: {error}"))?;

        tauri::async_runtime::spawn_blocking(move || receiver.recv_timeout(Duration::from_secs(60)))
            .await
            .map_err(|error| format!("PDF export task failed: {error}"))?
            .map_err(|error| format!("PDF export callback failed or timed out: {error}"))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, path);
        Err("controlled PDF export is only available on Windows".to_string())
    }
}

/// Async because `reveal` blocks its caller until the file manager answers:
/// on Windows it spawns a COM worker for `SHOpenFolderAndSelectItems` and
/// joins it, on macOS it waits for `open -R`. Selecting a file on a network
/// volume makes that wait the share's, and on the main thread it would stall
/// every window until it returns.
#[tauri::command]
#[specta::specta]
pub async fn open_file_folder(path: String) -> Result<(), String> {
    blocking(move || opener::reveal(path).map_err(|e| e.to_string())).await
}

/// Extensions whose default handler runs the file instead of showing it,
/// including launchers and shortcuts that run or open something else.
#[cfg(target_os = "macos")]
const LAUNCHABLE_EXTENSIONS: &[&str] = &[
    "app", "command", "tool", "terminal", "workflow", "action", "prefpane", "pkg", "mpkg",
    "webloc", "inetloc", "fileloc", "jar", "sh", "bash", "zsh", "csh", "ksh", "py",
];
#[cfg(target_os = "windows")]
const LAUNCHABLE_EXTENSIONS: &[&str] = &[
    "exe",
    "com",
    "bat",
    "cmd",
    "ps1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "lnk",
    "msi",
    "msp",
    "scr",
    "hta",
    "pif",
    "cpl",
    "reg",
    "url",
    "application",
    "appref-ms",
    "msc",
    // hh.exe renders a compiled help file's HTML with script enabled.
    "chm",
    // msdt.exe runs the troubleshooter's embedded PowerShell.
    "diagcab",
    "jar",
];
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const LAUNCHABLE_EXTENSIONS: &[&str] = &["desktop", "appimage", "run", "sh", "jar"];

/// Whether opening `path` with the OS default handler would run a program.
/// A symlink opens its target, so both names are checked.
fn is_launchable(path: &Path) -> bool {
    let target = fs::canonicalize(path).ok();
    std::iter::once(path)
        .chain(target.as_deref())
        .any(|p| has_launchable_extension(p) || is_extensionless_executable(p))
}

fn has_launchable_extension(path: &Path) -> bool {
    // Windows drops trailing dots and spaces from a name: `x.exe.` is `x.exe`.
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    name.trim_end_matches(['.', ' '])
        .rsplit_once('.')
        .is_some_and(|(_, ext)| LAUNCHABLE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
}

/// The executable bit only counts without an extension: a file with one is
/// opened by the handler for its type, and on exFAT, NTFS and SMB volumes
/// every file reports the bit set. An extensionless executable opens in
/// Terminal on macOS and runs from Linux file managers.
#[cfg(unix)]
fn is_extensionless_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.extension().is_none()
        && fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_extensionless_executable(_path: &Path) -> bool {
    false
}

/// Asked before a local-file link is handed to `openPath`: a launchable
/// target is revealed in the file manager instead of run. Async because the
/// metadata read waits on whatever volume holds the path.
#[tauri::command]
#[specta::specta]
pub async fn is_launchable_path(path: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || is_launchable(Path::new(&path)))
        .await
        .unwrap_or(true)
}

/// Async because a rename is a round trip to whatever holds the path — on a
/// network or removable volume, seconds of blocking I/O for a metadata
/// operation that looks instant on a local disk.
#[tauri::command]
#[specta::specta]
pub async fn rename_file(old_path: String, new_path: String) -> Result<(), String> {
    blocking(move || rename_file_blocking(Path::new(&old_path), Path::new(&new_path))).await
}

/// `fs::rename` replaces an existing target without asking, so a new name
/// that is already taken is refused. The exception is a target that is the
/// same file under another spelling — `a.md` to `A.md` on a case-insensitive
/// volume — which `canonical_identity` recognizes.
///
/// A rename names a file in the same folder. The frontend builds the new path
/// by swapping the last segment for what the user typed, so `sub/x.md` there
/// would move the file into a subfolder and `..` would name the folder itself.
fn rename_file_blocking(old_path: &Path, new_path: &Path) -> Result<(), String> {
    if new_path.parent() != old_path.parent() || new_path.file_name().is_none() {
        return Err("The new name must not contain a path separator".to_string());
    }
    if fs::symlink_metadata(new_path).is_ok() && !is_same_file(old_path, new_path) {
        let name = new_path.file_name().unwrap_or_default().to_string_lossy();
        return Err(format!("\"{name}\" already exists"));
    }
    fs::rename(old_path, new_path).map_err(|e| e.to_string())
}

fn is_same_file(a: &Path, b: &Path) -> bool {
    matches!(
        (canonical_identity(a), canonical_identity(b)),
        (Ok(a), Ok(b)) if a == b
    )
}

/// Async because arming a watcher opens the watched path, and an unreachable
/// one costs the full share timeout before it fails — `\\wsl$\…` with the
/// distro stopped is the case that prompted this. Inserting the new watcher
/// also drops the window's previous one, and that drop joins its thread.
///
/// `State` is resolved inside the closure rather than taken as a parameter:
/// `State<'_, _>` borrows from the app and cannot cross into a `'static`
/// blocking task. It is injected by Tauri either way, so the command's
/// frontend-facing arguments are unchanged.
#[tauri::command]
#[specta::specta]
pub async fn watch_file(
    window: tauri::Window,
    handle: AppHandle,
    path: String,
) -> Result<(), String> {
    let state_handle = handle.clone();
    blocking(move || {
        let state = state_handle.state::<WatcherState>();
        window_runtime::watch_file(window, handle, state, path)
    })
    .await
}

/// Records what colour the NEXT window should be painted before it has a webview.
///
/// The argument is an appearance — `"dark"`, `"light"` or `"system"` — and not
/// the theme the user picked. The theme itself is a frontend setting that lives
/// in `localStorage`, and one of its forms, `vscode:<name>`, is dark or light
/// according to a `type` field inside an imported JSON file. Resolving that here
/// would mean a second theme parser in Rust; the frontend has already parsed the
/// file by the time it applies the theme, so it sends the answer instead.
/// `app.rs` is the only reader — see the background colour it picks at startup.
#[tauri::command]
#[specta::specta]
pub fn save_theme(app: AppHandle, theme: Appearance) -> Result<(), String> {
    let theme_path = window_runtime::config_file(&app, "theme.txt")?;
    atomic_write(&theme_path, theme.as_str().as_bytes()).map_err(|e| e.to_string())
}

/// What `save_theme` writes to `theme.txt` and `app.rs` reads back, one word.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum Appearance {
    System,
    Light,
    Dark,
}

impl Appearance {
    fn as_str(self) -> &'static str {
        match self {
            Appearance::System => "system",
            Appearance::Light => "light",
            Appearance::Dark => "dark",
        }
    }

    /// `theme.txt` as written. Anything else — no file, or the raw theme name
    /// older builds wrote — asks the OS.
    pub fn from_saved(saved: &str) -> Self {
        [Appearance::Light, Appearance::Dark]
            .into_iter()
            .find(|appearance| appearance.as_str() == saved)
            .unwrap_or(Appearance::System)
    }
}

fn themes_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let config_dir = crate::portable::config_dir(app).map_err(|e| e.to_string())?;
    Ok(config_dir.join("themes"))
}

fn theme_slug(value: &str) -> String {
    let lowercase = value.to_lowercase();
    lowercase
        .split(|c: char| !c.is_alphanumeric())
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

#[tauri::command]
#[specta::specta]
pub async fn fetch_vscode_theme(app: AppHandle, url: String) -> Result<String, String> {
    use std::io::Cursor;
    // Parse URL: e.g. https://vscodethemes.com/e/teabyii.ayu/ayu-dark-bordered
    let parts: Vec<&str> = url.split('/').collect();
    if parts.len() < 5 || parts[3] != "e" {
        return Err("Invalid vscodethemes.com URL".to_string());
    }
    let pub_ext = parts[4];
    let theme_name = parts
        .get(5)
        .unwrap_or(&"")
        .split('?')
        .next()
        .unwrap_or("")
        .to_string();
    let pe_parts: Vec<&str> = pub_ext.split('.').collect();
    if pe_parts.len() != 2 {
        return Err("Invalid extension format in URL".to_string());
    }
    let publisher = pe_parts[0];
    let extension = pe_parts[1];

    let vsix_url = format!("https://{publisher}.gallery.vsassets.io/_apis/public/gallery/publisher/{publisher}/extension/{extension}/latest/assetbyname/Microsoft.VisualStudio.Services.VSIXPackage");

    // Bound the request explicitly. `reqwest::get` has no timeout at all, so
    // a marketplace host that accepts the connection and then stalls leaves
    // the theme import pending for the rest of the session.
    let client = reqwest::Client::builder()
        .connect_timeout(VSIX_CONNECT_TIMEOUT)
        .timeout(VSIX_REQUEST_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = client
        .get(&vsix_url)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "VSIX download failed with HTTP {}",
            response.status()
        ));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_VSIX_DOWNLOAD_BYTES as u64)
    {
        return Err("VSIX download exceeds the allowed size".to_string());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > MAX_VSIX_DOWNLOAD_BYTES {
            return Err("VSIX download exceeds the allowed size".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }

    let reader = Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(reader).map_err(|e| e.to_string())?;
    validate_vsix_archive_limits(&mut archive)?;

    let package_json_data = if let Ok(file) = archive.by_name("extension/package.json") {
        if file.size() > MAX_THEME_JSON_BYTES {
            return Err("VSIX package manifest exceeds the allowed size".to_string());
        }
        read_zip_entry_to_string(file, MAX_THEME_JSON_BYTES)?
    } else {
        return Err("No package.json found in VSIX".to_string());
    };

    let package_json: serde_json::Value =
        serde_json::from_str(&package_json_data).map_err(|e| e.to_string())?;
    let themes = package_json
        .get("contributes")
        .and_then(|c| c.get("themes"))
        .and_then(|t| t.as_array())
        .ok_or("No themes found in extension")?;

    let mut theme_path = None;
    let mut matched_name_str = theme_name.clone();

    for t in themes {
        let label = t
            .get("label")
            .or(t.get("id"))
            .and_then(|l| l.as_str())
            .unwrap_or("");
        let path = t.get("path").and_then(|p| p.as_str()).unwrap_or("");

        let label_slug = theme_slug(label);

        // If theme_name is empty, just take the first one
        if theme_name.is_empty()
            || label_slug == theme_name.to_lowercase()
            || path.to_lowercase().contains(&theme_name.to_lowercase())
        {
            theme_path = Some(path.to_string());
            if theme_name.is_empty() {
                matched_name_str = label_slug;
            }
            break;
        }
    }

    if let Some(mut path) = theme_path {
        if path.starts_with("./") {
            path = path[2..].to_string();
        }
        let full_path = format!("extension/{}", path).replace("\\", "/");
        let theme_file = archive.by_name(&full_path).map_err(|e| e.to_string())?;
        if theme_file.size() > MAX_THEME_JSON_BYTES {
            return Err("VSIX theme file exceeds the allowed size".to_string());
        }
        let theme_json = read_zip_entry_to_string(theme_file, MAX_THEME_JSON_BYTES)?;

        let themes_dir = themes_dir(&app)?;
        fs::create_dir_all(&themes_dir).map_err(|e| e.to_string())?;

        let dest_name = if matched_name_str.is_empty() {
            "downloaded_theme".to_string()
        } else {
            matched_name_str.clone()
        };
        let dest_name = safe_path_component(&dest_name, "theme name")?;
        let theme_file_path = themes_dir.join(format!("{}.json", dest_name));
        atomic_write(&theme_file_path, theme_json.as_bytes()).map_err(|e| e.to_string())?;

        return Ok(dest_name.to_string());
    }

    Err("Theme name not found in extension".to_string())
}

#[tauri::command]
#[specta::specta]
pub fn get_saved_vscode_themes(app: AppHandle) -> Result<Vec<String>, String> {
    let themes_dir = themes_dir(&app)?;
    let mut themes = Vec::new();
    if let Ok(entries) = fs::read_dir(themes_dir) {
        for entry in entries.flatten() {
            if let Some(ext) = entry.path().extension() {
                if ext == "json" {
                    if let Some(name) = entry.path().file_stem().and_then(|n| n.to_str()) {
                        themes.push(name.to_string());
                    }
                }
            }
        }
    }
    Ok(themes)
}

#[tauri::command]
#[specta::specta]
pub fn read_vscode_theme(app: AppHandle, name: String) -> Result<String, String> {
    let themes_dir = themes_dir(&app)?;
    let name = safe_path_component(&name, "theme name")?;
    let theme_file_path = themes_dir.join(format!("{}.json", name));
    fs::read_to_string(theme_file_path).map_err(|e| e.to_string())
}

/// Installs a theme carried in a settings file (#134), so importing settings
/// on another machine does not mean finding the theme on vscodethemes.com again.
/// The file may come from anyone: the name is one path component and the JSON
/// is held to the same size limit as a downloaded theme.
#[tauri::command]
#[specta::specta]
pub fn install_vscode_theme(app: AppHandle, name: String, json: String) -> Result<(), String> {
    write_vscode_theme(&themes_dir(&app)?, &name, &json)
}

fn write_vscode_theme(themes_dir: &Path, name: &str, json: &str) -> Result<(), String> {
    let name = safe_path_component(name, "theme name")?;
    if json.len() as u64 > MAX_THEME_JSON_BYTES {
        return Err("Theme exceeds the allowed size".to_string());
    }
    serde_json::from_str::<serde_json::Value>(json).map_err(|e| e.to_string())?;
    fs::create_dir_all(themes_dir).map_err(|e| e.to_string())?;
    atomic_write(&themes_dir.join(format!("{}.json", name)), json.as_bytes())
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub fn delete_vscode_theme(app: AppHandle, name: String) -> Result<(), String> {
    let themes_dir = themes_dir(&app)?;
    let name = safe_path_component(&name, "theme name")?;
    let theme_file_path = themes_dir.join(format!("{}.json", name));
    fs::remove_file(theme_file_path).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub fn is_win11() -> bool {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let hklim = RegKey::predef(HKEY_LOCAL_MACHINE);
        if let Ok(current_version) =
            hklim.open_subkey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion")
        {
            if let Ok(current_build) = current_version.get_value::<String, _>("CurrentBuild") {
                if let Ok(build_num) = current_build.parse::<u32>() {
                    return build_num >= 22000;
                }
            }
        }
    }
    false
}

/// Async because enumerating every installed font family is a slow,
/// filesystem-heavy call (fontconfig on Linux, DirectWrite on Windows,
/// CoreText on macOS) and the settings dialog invokes it on open. On the main
/// thread it stalls every window for the duration.
#[tauri::command]
#[specta::specta]
pub async fn get_system_fonts() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        use font_kit::source::SystemSource;
        let source = SystemSource::new();
        let mut families = source.all_families().unwrap_or_default();
        families.sort();
        families.dedup();
        families
    })
    .await
    .unwrap_or_default()
}

/// Whether this install is able to replace its own binary.
///
/// `tauri-plugin-updater` has exactly one install strategy on Linux: rename the
/// downloaded file over the running executable. That works for an AppImage,
/// which is a file the user owns, and for nothing else — a `.deb` or `.rpm`
/// puts the binary in `/usr/bin` and a snap mounts it from a read-only
/// squashfs.
///
/// It would normally choose `install_deb` / `install_rpm` instead, from a bundle
/// type patched into the binary after the build. That patch fails on Linux —
/// three `Failed to add bundler type to the binary` warnings in every release
/// build, one per bundle — so `tauri_utils::platform::bundle_type()` returns
/// `None` and all three formats fall through to the AppImage path. Those users
/// were told an update existed and then watched it fail to install. See #570;
/// `build.yml` already documents the same missing symbol for a different
/// consequence, the shape of `latest.json`'s platform keys.
///
/// Read through `Env` rather than `std::env::var("APPIMAGE")` directly: tauri
/// also checks that the running executable sits under `$TMPDIR/.mount_`, so
/// setting the variable by hand cannot make a package-managed install claim it
/// is updatable.
///
/// Windows and macOS are unaffected. Windows' updater runs the downloaded NSIS
/// installer rather than overwriting anything in place, and macOS is the one
/// platform where `bundle_type()` answers without the patch.
#[tauri::command]
#[specta::specta]
pub fn self_update_supported(app: AppHandle) -> bool {
    #[cfg(target_os = "linux")]
    let is_appimage = app.env().appimage.is_some();
    #[cfg(not(target_os = "linux"))]
    let is_appimage = {
        let _ = app;
        false
    };
    self_update_supported_for(is_appimage)
}

/// Only Linux is gated: there only an AppImage can be replaced in place.
fn self_update_supported_for(is_appimage: bool) -> bool {
    !cfg!(target_os = "linux") || is_appimage
}

#[tauri::command]
#[specta::specta]
pub fn get_os_type() -> String {
    match std::env::consts::OS {
        os @ ("macos" | "windows" | "linux") => os,
        _ => "unknown",
    }
    .to_string()
}

/// Keep one `arboard::Clipboard` alive for the rest of the process, so that
/// what we copy survives the command that copied it (#729).
///
/// On X11 there is no clipboard store: the copying process owns the CLIPBOARD
/// selection and hands the bytes over when another app asks for them. arboard
/// serves those requests from a background thread and an invisible window it
/// destroys when the last `Clipboard` drops — which, with one built and
/// dropped per command, is the moment `clipboard_write_text` returns. Its only
/// parting move is to offer the data to a clipboard manager, so on a desktop
/// that ships one (GNOME) copying appears to work and on one that does not
/// (XFCE, the reporter's) everything Markpad copies is gone before it can be
/// pasted. Holding an instance keeps the window and the ownership; the
/// per-command `Clipboard::new()`s below reuse arboard's global and their drop
/// becomes a no-op.
///
/// Nowhere else needs this. On Wayland arboard uses the data-control protocol
/// (wl-clipboard-rs) when `WAYLAND_DISPLAY` is set and the compositor offers
/// it. Each copy is then served by a detached thread that no `Clipboard` owns,
/// so the instance forgotten here is an empty struct. A compositor without the
/// protocol falls back to X11 through XWayland, where the above applies. macOS
/// and Windows write into a store the system owns.
#[cfg(all(unix, not(target_os = "macos")))]
fn retain_clipboard_ownership() {
    use std::sync::atomic::AtomicBool;
    static RETAINED: AtomicBool = AtomicBool::new(false);

    retain_forever(&RETAINED, || arboard::Clipboard::new().ok());
}

/// Builds one value with `make` and never drops it. Racing threads would leak a
/// second handle, not a second connection; both are `Arc`s onto the same
/// global. Failure is not recorded, so a copy attempted before the display is
/// reachable does not poison later ones.
#[cfg(any(test, all(unix, not(target_os = "macos"))))]
fn retain_forever<T>(retained: &std::sync::atomic::AtomicBool, make: impl FnOnce() -> Option<T>) {
    use std::sync::atomic::Ordering;
    if retained.load(Ordering::Relaxed) {
        return;
    }
    if let Some(value) = make() {
        std::mem::forget(value);
        retained.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
#[specta::specta]
pub fn clipboard_write_text(text: String) -> Result<(), String> {
    #[cfg(all(unix, not(target_os = "macos")))]
    retain_clipboard_ownership();

    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.set_text(text).map_err(|e| e.to_string())
}

/// A PNG, base64-encoded, put on the clipboard as an image: a Mermaid diagram
/// the preview drew onto a canvas (#1085). Through arboard, like the text, so
/// it survives on X11 the same way; the webview's own clipboard is not used.
#[tauri::command]
#[specta::specta]
pub async fn clipboard_write_image(png_base64: String) -> Result<(), String> {
    blocking(move || {
        use base64::{engine::general_purpose, Engine as _};
        let png = general_purpose::STANDARD
            .decode(png_base64)
            .map_err(|e| e.to_string())?;
        let image = image::load_from_memory_with_format(&png, image::ImageFormat::Png)
            .map_err(|e| e.to_string())?
            .to_rgba8();

        #[cfg(all(unix, not(target_os = "macos")))]
        retain_clipboard_ownership();

        let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
        clipboard
            .set_image(arboard::ImageData {
                width: image.width() as usize,
                height: image.height() as usize,
                bytes: std::borrow::Cow::Owned(image.into_raw()),
            })
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn clipboard_read_text() -> Result<String, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.get_text().map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn clipboard_read_table() -> Result<(String, String), String> {
    blocking(|| {
        let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
        // Bound both representations before passing clipboard data to the webview.
        let html = clipboard.get().html().unwrap_or_default();
        let text = clipboard.get_text().unwrap_or_default();
        if html.len() > 1_048_576 || text.len() > 1_048_576 {
            return Err("Clipboard table too large".into());
        }
        Ok((html, text))
    })
    .await
}

/// Files copied in Explorer or Finder: the clipboard holds their paths, not
/// their pixels (#768). A path that is not valid UTF-8 is skipped, since the
/// frontend could not hand it back to `copy_file_to_img`.
#[tauri::command]
#[specta::specta]
pub fn clipboard_read_file_list() -> Result<Vec<String>, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    let paths = clipboard.get().file_list().map_err(|e| e.to_string())?;
    Ok(paths
        .into_iter()
        .filter_map(|path| path.into_os_string().into_string().ok())
        .collect())
}

/// Async so the resize and PNG encode of a screenshot-sized image run on the
/// blocking pool: a sync command runs on the main thread and freezes the window.
#[tauri::command]
#[specta::specta]
pub async fn clipboard_read_image(macos_image_scaling: bool) -> Result<String, String> {
    blocking(move || clipboard_read_image_blocking(macos_image_scaling)).await
}

fn clipboard_read_image_blocking(macos_image_scaling: bool) -> Result<String, String> {
    #[cfg(not(target_os = "macos"))]
    let _ = macos_image_scaling;

    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    let image = clipboard.get_image().map_err(|e| e.to_string())?;

    let (bytes, width, height) = (image.bytes, image.width as u32, image.height as u32);

    #[cfg(target_os = "macos")]
    let (bytes, width, height) = if macos_image_scaling {
        use image::{DynamicImage, RgbaImage};
        // Whole pixels only, zero-padded to the declared size: a short buffer
        // leaves the missing pixels transparent rather than failing.
        let mut raw = bytes[..bytes.len() / 4 * 4].to_vec();
        raw.resize(width as usize * height as usize * 4, 0);
        let buffer = RgbaImage::from_raw(width, height, raw)
            .ok_or_else(|| "Clipboard image is too large".to_string())?;
        let (width, height) = (width / 2, height / 2);
        let resized = DynamicImage::ImageRgba8(buffer).resize(
            width,
            height,
            image::imageops::FilterType::Lanczos3,
        );
        (
            std::borrow::Cow::Owned(resized.to_rgba8().into_raw()),
            width,
            height,
        )
    } else {
        (bytes, width, height)
    };

    use image::ImageEncoder;
    let mut png_data = Vec::new();
    image::codecs::png::PngEncoder::new(&mut png_data)
        .write_image(&bytes, width, height, image::ExtendedColorType::Rgba8)
        .map_err(|e| e.to_string())?;

    use base64::{engine::general_purpose, Engine as _};
    Ok(general_purpose::STANDARD.encode(&png_data))
}

#[tauri::command]
#[specta::specta]
pub async fn save_image(
    parent_dir: String,
    filename: String,
    base64_data: String,
    image_directory: String,
) -> Result<String, String> {
    blocking(move || save_image_blocking(&parent_dir, &filename, &base64_data, &image_directory))
        .await
}

fn save_image_blocking(
    parent_dir: &str,
    filename: &str,
    base64_data: &str,
    image_directory: &str,
) -> Result<String, String> {
    let filename = safe_path_component(filename, "image filename")?;
    let (root, img_dir) = resolve_image_directory(parent_dir, image_directory)?;
    let file_path = img_dir.join(filename);
    ensure_path_within_root(&root, &file_path)?;

    // remove potential data:image/png;base64, prefix
    let b64 = if let Some(pos) = base64_data.find("base64,") {
        &base64_data[pos + 7..]
    } else {
        base64_data
    };

    use base64::{engine::general_purpose, Engine as _};
    let bytes = general_purpose::STANDARD
        .decode(b64)
        .map_err(|e: base64::DecodeError| e.to_string())?;

    atomic_write(&file_path, &bytes).map_err(|e| e.to_string())?;

    Ok(image_rel_path(image_directory, filename))
}

/// The link text for `name` in `image_directory`, relative to the document.
fn image_rel_path(image_directory: &str, name: &str) -> String {
    if image_directory.is_empty() {
        name.to_string()
    } else {
        format!("{}/{}", image_directory, name)
    }
}

#[tauri::command]
#[specta::specta]
pub async fn copy_file_to_img(
    src_path: String,
    parent_dir: String,
    image_directory: String,
) -> Result<String, String> {
    blocking(move || copy_file_to_img_blocking(&src_path, &parent_dir, &image_directory)).await
}

/// How many conflict names to try before giving up. Chromium's download path
/// reservation gives up after 100 for the same reason: past that, the user is
/// better served by an error than by an unbounded directory scan.
const MAX_IMG_NAME_ATTEMPTS: u32 = 100;

/// Builds the `attempt`-th conflict name, e.g. `photo_1.png`, `photo_2.png`.
///
/// `_` because the name goes into a Markdown link, where `()` and spaces need
/// escaping. No dot when `ext` is empty (a dotfile such as `.png`): Windows
/// drops a trailing dot, and the link would point at nothing.
fn img_conflict_name(stem: &str, ext: &str, attempt: u32) -> String {
    if ext.is_empty() {
        format!("{stem}_{attempt}")
    } else {
        format!("{stem}_{attempt}.{ext}")
    }
}

fn copy_file_to_img_blocking(
    src_path: &str,
    parent_dir: &str,
    image_directory: &str,
) -> Result<String, String> {
    let (root, img_dir) = resolve_image_directory(parent_dir, image_directory)?;

    let src = Path::new(src_path);
    if !src.exists() {
        return Err("Source file does not exist".to_string());
    }

    let file_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid source filename".to_string())?;
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("image");
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("");

    let mut source = fs::File::open(src).map_err(|e| e.to_string())?;

    // `create_new` claims the name atomically (`O_EXCL` / `CREATE_NEW`), so
    // two concurrent drops cannot overwrite each other's image. Streaming into
    // our own handle, rather than `fs::copy`, keeps a read-only source's mode
    // bits off the copy.
    let mut dest_name = file_name.to_string();
    let mut attempt: u32 = 0;
    loop {
        let candidate = img_dir.join(&dest_name);
        ensure_path_within_root(&root, &candidate)?;
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(mut dest) => {
                // The name is ours; only the bytes can still fail. Drop the
                // placeholder if they do, so a failed drop does not leave a
                // truncated image behind under a name the user may reuse.
                if let Err(e) = std::io::copy(&mut source, &mut dest) {
                    drop(dest);
                    let _ = fs::remove_file(&candidate);
                    return Err(e.to_string());
                }
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                attempt += 1;
                if attempt > MAX_IMG_NAME_ATTEMPTS {
                    return Err(format!(
                        "Too many images named \"{}\" in this folder",
                        file_name
                    ));
                }
                dest_name = img_conflict_name(stem, ext, attempt);
            }
            Err(e) => return Err(e.to_string()),
        }
    }

    Ok(image_rel_path(image_directory, &dest_name))
}

/// Async because `fs::copy` streams the whole file. On a network or removable
/// volume that is seconds of blocking I/O, and on the main thread it would
/// stall every window until the copy completes — the same reason its sibling
/// `copy_file_to_img` already runs on the blocking pool.
#[tauri::command]
#[specta::specta]
pub async fn copy_file(src: String, dest: String) -> Result<(), String> {
    blocking(move || copy_file_blocking(Path::new(&src), Path::new(&dest))).await
}

/// `fs::copy` truncates `dest` before reading `src`, so copying a file onto
/// itself would empty it. That copy is a no-op, and is skipped as one.
fn copy_file_blocking(src: &Path, dest: &Path) -> Result<(), String> {
    if is_same_file(src, dest) {
        return Ok(());
    }
    fs::copy(src, dest).map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn list_directory_contents(path: String) -> Result<Vec<String>, String> {
    blocking(move || {
        let dir = Path::new(&path);
        if !dir.exists() || !dir.is_dir() {
            return Err("Not a directory".to_string());
        }

        let mut entries = Vec::new();
        for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name().to_string_lossy().to_string();
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir {
                entries.push(format!("{}/", name));
            } else {
                entries.push(name);
            }
        }
        Ok(entries)
    })
    .await
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::fs_safety::tests::temp_path;
    use std::path::PathBuf;

    /// Compiles only when `command` returns a future: Tauri runs a sync command
    /// on the main thread, which freezes every window until it returns.
    pub(crate) fn runs_off_the_main_thread<F: std::future::Future>(_command: F) {}

    #[test]
    fn clipboard_read_image_runs_off_the_main_thread() {
        // The resize and PNG encode of a screenshot-sized image. Built, never run.
        let _ = || runs_off_the_main_thread(clipboard_read_image(false));
    }

    // The window colour at startup comes from the word `save_theme` wrote, so
    // the reader has to know every word the writer can send, and the words
    // already in users' theme.txt files keep their meaning.
    #[test]
    fn the_startup_reader_reads_back_every_appearance_save_theme_writes() {
        for appearance in [Appearance::System, Appearance::Light, Appearance::Dark] {
            assert_eq!(Appearance::from_saved(appearance.as_str()), appearance);
        }
        assert_eq!(Appearance::from_saved("dark"), Appearance::Dark);
        assert_eq!(Appearance::from_saved("light"), Appearance::Light);
        assert_eq!(
            Appearance::from_saved("vscode:Ayu Dark"),
            Appearance::System
        );
    }

    #[test]
    fn an_imported_theme_is_written_only_when_its_name_and_json_are_safe() {
        let themes = temp_path("install-theme").join("themes");
        write_vscode_theme(&themes, "ayu-dark", r#"{"type":"dark"}"#).unwrap();
        assert_eq!(
            fs::read_to_string(themes.join("ayu-dark.json")).unwrap(),
            r#"{"type":"dark"}"#
        );

        assert!(write_vscode_theme(&themes, "../escape", "{}").is_err());
        assert!(write_vscode_theme(&themes, "broken", "not json").is_err());
        assert!(!themes.join("broken.json").exists());
        let _ = fs::remove_dir_all(themes.parent().unwrap());
    }

    #[test]
    fn zip_entry_reads_stop_at_the_limit_even_when_the_header_understates_size() {
        let payload = vec![b'a'; 64];
        assert_eq!(
            read_zip_entry_to_string(payload.as_slice(), 64)
                .unwrap()
                .len(),
            64,
        );
        assert!(
            read_zip_entry_to_string(payload.as_slice(), 32).is_err(),
            "an entry larger than the ceiling must be rejected, not buffered",
        );
    }

    #[test]
    fn export_data_url_uses_mime_from_extension_case_insensitively() {
        assert_eq!(
            mime_type_for_export_path(Path::new("diagram.PNG")),
            Some("image/png")
        );
        assert_eq!(
            mime_type_for_export_path(Path::new("photo.JpEg")),
            Some("image/jpeg")
        );
        assert_eq!(
            mime_type_for_export_path(Path::new("vector.svg")),
            Some("image/svg+xml")
        );
        assert_eq!(mime_type_for_export_path(Path::new("unknown.bin")), None);
    }

    /// Image types that inlined as octet-stream before export was limited to
    /// the table keep inlining, now under their own type.
    #[test]
    fn export_data_url_knows_the_less_common_image_types() {
        for (name, mime) in [
            ("scan.tif", "image/tiff"),
            ("scan.TIFF", "image/tiff"),
            ("photo.heic", "image/heic"),
            ("photo.heif", "image/heif"),
            ("photo.avif", "image/avif"),
            ("photo.jxl", "image/jxl"),
        ] {
            assert_eq!(
                mime_type_for_export_path(Path::new(name)),
                Some(mime),
                "{name}"
            );
        }
    }

    #[test]
    fn export_data_url_inlines_images_only() {
        // `![](../../.ssh/id_rsa)` was read and base64-embedded into the
        // exported HTML as `application/octet-stream`.
        let root = temp_path("export-data-url");
        fs::create_dir_all(&root).unwrap();
        let key = root.join("id_rsa");
        let image = root.join("pic.png");
        fs::write(&key, b"secret").unwrap();
        fs::write(&image, b"png").unwrap();

        let read = |path: &PathBuf| {
            tauri::async_runtime::block_on(read_file_as_data_url(
                path.to_string_lossy().into_owned(),
            ))
        };
        assert!(read(&key).is_err());
        assert_eq!(read(&image).unwrap(), "data:image/png;base64,cG5n");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_save_to_a_share_trusts_its_host_like_a_read_does() {
        // Save As into `\\host\share\` left the host untrusted until the
        // file was reopened, so its relative images were refused. The write
        // itself fails here (no such share); the attempt already touched it.
        let doc = "//markpad-saved.invalid/share/doc.md";
        assert!(!crate::asset_protocol::is_trusted_host(doc));
        let _ = tauri::async_runtime::block_on(save_file_content(
            doc.to_owned(),
            String::new(),
            "UTF-8".to_owned(),
        ));
        assert!(crate::asset_protocol::is_trusted_host(
            "//markpad-saved.invalid/share/pic.png"
        ));
    }

    #[test]
    fn a_link_to_a_program_is_launchable_and_a_data_file_is_not() {
        let root = temp_path("launchable");
        fs::create_dir_all(root.join("folder")).unwrap();
        for name in [
            "data.csv",
            "report.pdf",
            "notes.txt",
            "tool.jar",
            "Setup.JAR",
        ] {
            fs::write(root.join(name), b"x").unwrap();
        }
        let launchable = |name: &str| is_launchable(&root.join(name));

        assert!(!launchable("data.csv"));
        assert!(!launchable("report.pdf"));
        assert!(!launchable("notes.txt"));
        assert!(!launchable("folder"));
        assert!(launchable("tool.jar"));
        assert!(launchable("Setup.JAR"));
        // Windows drops trailing dots and spaces from a name, so `x.jar.`
        // opens `x.jar`.
        assert!(launchable("tool.jar. "));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let program = root.join("program");
            fs::write(&program, b"#!/bin/sh\n").unwrap();
            fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
            assert!(launchable("program"));
            fs::set_permissions(&program, fs::Permissions::from_mode(0o644)).unwrap();
            assert!(!launchable("program"));

            // A symlink opens its target.
            std::os::unix::fs::symlink(root.join("tool.jar"), root.join("innocent")).unwrap();
            assert!(launchable("innocent"));
        }

        #[cfg(target_os = "macos")]
        {
            fs::create_dir_all(root.join("Calculator.app")).unwrap();
            assert!(launchable("Calculator.app"));
            assert!(launchable("setup.command"));
            assert!(launchable("run.terminal"));
        }

        #[cfg(target_os = "windows")]
        for name in [
            "x.exe", "x.bat", "x.cmd", "x.ps1", "x.vbs", "x.lnk", "x.msi", "x.scr", "x.hta",
        ] {
            assert!(launchable(name), "{name}");
        }

        // Not programs, but their handlers run script the file carries.
        #[cfg(target_os = "windows")]
        for name in ["x.chm", "x.diagcab"] {
            assert!(launchable(name), "{name}");
        }

        #[cfg(target_os = "linux")]
        for name in ["x.desktop", "x.AppImage"] {
            assert!(launchable(name), "{name}");
        }

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn export_data_url_encodes_bytes_with_mime() {
        assert_eq!(
            file_bytes_to_data_url("image/png", b"Markpad"),
            "data:image/png;base64,TWFya3BhZA==",
        );
    }

    #[test]
    fn renaming_onto_an_existing_file_refuses_and_keeps_both() {
        // Tab rename called `fs::rename` straight through, and rename replaces
        // an existing target without asking: renaming a.md to b.md in a folder
        // that already held b.md destroyed b.md.
        let root = temp_path("rename-existing");
        fs::create_dir_all(&root).unwrap();
        let a = root.join("a.md");
        let b = root.join("b.md");
        fs::write(&a, b"a").unwrap();
        fs::write(&b, b"b").unwrap();

        assert!(rename_file_blocking(&a, &b).is_err());
        assert_eq!(fs::read(&a).unwrap(), b"a");
        assert_eq!(fs::read(&b).unwrap(), b"b");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_rename_never_leaves_the_files_folder() {
        // The new name is typed into the tab's Rename prompt and joined onto
        // the old folder, so a separator in it would move the file.
        let root = temp_path("rename-separator");
        fs::create_dir_all(root.join("sub")).unwrap();
        let a = root.join("a.md");
        fs::write(&a, b"a").unwrap();

        assert!(rename_file_blocking(&a, &root.join("sub").join("x.md")).is_err());
        assert!(rename_file_blocking(&a, &root.join("..")).is_err());
        assert_eq!(fs::read(&a).unwrap(), b"a");
        assert!(!root.join("sub").join("x.md").exists());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_case_only_rename_still_goes_through() {
        // On a case-insensitive volume `A.md` already "exists" — it is a.md
        // itself — so the existing-target check must compare identity, not
        // just ask whether the new name resolves.
        let root = temp_path("rename-case");
        fs::create_dir_all(&root).unwrap();
        let lower = root.join("a.md");
        let upper = root.join("A.md");
        fs::write(&lower, b"a").unwrap();

        rename_file_blocking(&lower, &upper).unwrap();
        let names: Vec<_> = fs::read_dir(&root)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, ["A.md"]);
        assert_eq!(fs::read(&upper).unwrap(), b"a");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn copying_a_file_onto_itself_leaves_it_intact() {
        // "Save image as" onto the image's own path: `fs::copy` opens the
        // destination with truncate before reading the source, so the file
        // came out empty.
        let root = temp_path("copy-self");
        fs::create_dir_all(&root).unwrap();
        let file = root.join("pic.png");
        fs::write(&file, b"image bytes").unwrap();

        copy_file_blocking(&file, &file).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"image bytes");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn theme_slug_collapses_punctuation_runs() {
        assert_eq!(theme_slug("SynthWave '84"), "synthwave-84");
    }

    /// Creates `<root>/src<i>/<name>` holding `body` and returns its path.
    fn drop_source(root: &Path, index: usize, name: &str, body: &[u8]) -> PathBuf {
        let dir = root.join(format!("src{index}"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(name);
        fs::write(&file, body).unwrap();
        file
    }

    fn drop_into_img(src: &Path, doc_dir: &Path) -> String {
        copy_file_to_img_blocking(src.to_str().unwrap(), doc_dir.to_str().unwrap(), "img").unwrap()
    }

    #[test]
    fn repeated_drops_of_the_same_name_never_overwrite_an_earlier_copy() {
        // Three same-named images from different folders, dropped in the same
        // second. The conflict name used to be a *second-resolution* timestamp
        // that was never re-checked for existence, so drops #2 and #3 computed
        // the identical name and #3 silently replaced the bytes behind a link
        // the document had already been given.
        let root = temp_path("imgcopy-repeat");
        let doc_dir = root.join("doc");
        fs::create_dir_all(&doc_dir).unwrap();
        let bodies: [&[u8]; 3] = [b"first", b"second", b"third"];
        let sources: Vec<PathBuf> = bodies
            .iter()
            .enumerate()
            .map(|(i, body)| drop_source(&root, i, "a.png", body))
            .collect();

        let written: Vec<String> = sources
            .iter()
            .map(|src| drop_into_img(src, &doc_dir))
            .collect();

        let distinct: std::collections::HashSet<&String> = written.iter().collect();
        assert_eq!(
            distinct.len(),
            written.len(),
            "two drops shared a name: {written:?}"
        );
        for (rel, body) in written.iter().zip(bodies.iter()) {
            assert_eq!(
                fs::read(doc_dir.join(rel)).unwrap(),
                *body,
                "{rel} no longer holds the image that was dropped for it",
            );
        }

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_conflicting_dotfile_name_does_not_grow_a_trailing_dot() {
        // ".png" is a dotfile, not an extension: the frontend's drop filter
        // reads the name with `split('.').pop()` and sees "png", so it lets it
        // through, while Rust's `Path::extension()` returns None. The old
        // format string appended the separator unconditionally, so the conflict
        // name ended in a dot. Windows strips a trailing dot when creating the
        // file, so the link written into the document named a file that does
        // not exist on disk; mac/Linux keep the dot and the link resolves.
        let root = temp_path("imgcopy-dotfile");
        let doc_dir = root.join("doc");
        fs::create_dir_all(&doc_dir).unwrap();
        let first = drop_source(&root, 0, ".png", b"first");
        let second = drop_source(&root, 1, ".png", b"second");

        drop_into_img(&first, &doc_dir);
        let rel = drop_into_img(&second, &doc_dir);

        assert!(!rel.ends_with('.'), "conflict name ends in a dot: {rel}");
        assert_eq!(fs::read(doc_dir.join(&rel)).unwrap(), b"second");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn concurrent_drops_of_the_same_name_each_get_their_own_file() {
        // Two windows dropping the same image at the same moment: an
        // `exists()` test followed by a separate copy leaves a window in which
        // both callers see the name as free and one copy lands on top of the
        // other.
        const DROPS: usize = 8;
        let root = temp_path("imgcopy-concurrent");
        let doc_dir = root.join("doc");
        fs::create_dir_all(&doc_dir).unwrap();
        let sources: Vec<(PathBuf, Vec<u8>)> = (0..DROPS)
            .map(|i| {
                let body = format!("image-{i}").into_bytes();
                (drop_source(&root, i, "a.png", &body), body)
            })
            .collect();

        let written: Vec<(String, Vec<u8>)> = std::thread::scope(|scope| {
            let handles: Vec<_> = sources
                .iter()
                .map(|(src, body)| {
                    let doc_dir = doc_dir.clone();
                    scope.spawn(move || (drop_into_img(src, &doc_dir), body.clone()))
                })
                .collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });

        let distinct: std::collections::HashSet<&String> =
            written.iter().map(|(rel, _)| rel).collect();
        assert_eq!(
            distinct.len(),
            DROPS,
            "concurrent drops shared a name: {written:?}"
        );
        for (rel, body) in &written {
            assert_eq!(
                &fs::read(doc_dir.join(rel)).unwrap(),
                body,
                "{rel} no longer holds the image that was dropped for it",
            );
        }

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_linux_gates_self_update() {
        // Windows runs the downloaded NSIS installer and macOS replaces the
        // bundle, so neither may be gated; on Linux only an AppImage updates.
        if cfg!(target_os = "linux") {
            assert!(self_update_supported_for(true));
            assert!(!self_update_supported_for(false));
        } else {
            assert!(self_update_supported_for(false));
            assert!(self_update_supported_for(true));
        }
    }

    #[test]
    fn the_retained_clipboard_handle_is_never_dropped() {
        // #729: arboard gives up X11 clipboard ownership when its last handle
        // drops, so the handle retained for the copy command must outlive it.
        use std::cell::Cell;
        use std::sync::atomic::AtomicBool;

        struct Handle<'a>(&'a Cell<u32>);
        impl Drop for Handle<'_> {
            fn drop(&mut self) {
                self.0.set(self.0.get() + 1);
            }
        }

        let drops = Cell::new(0);
        let made = Cell::new(0);
        let retained = AtomicBool::new(false);
        let make = || {
            made.set(made.get() + 1);
            Some(Handle(&drops))
        };

        // A display not reachable yet is not recorded as retained.
        retain_forever::<Handle>(&retained, || None);
        retain_forever(&retained, make);
        retain_forever(&retained, make);

        assert_eq!(made.get(), 1, "one handle, built once");
        assert_eq!(drops.get(), 0, "and never dropped");
    }
}
