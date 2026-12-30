//! The Tauri application itself: the builder chain and the command registry.
//! The macOS menu bar is built by each window's frontend (`appMenu.ts`).

use crate::window_runtime::{AppState, WatcherState};
use crate::{asset_protocol, commands, tab_transfer, window_runtime};
use std::fs;
use tauri::{Manager, Runtime};
use tauri_specta::{collect_commands, collect_events, Event};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    {
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    #[cfg(target_os = "windows")]
    {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--enable-features=SmoothScrolling",
        );
    }

    let specta = bindings_builder();
    let invoke_handler = specta.invoke_handler();
    tauri::Builder::default()
        // The frontend installs the menu; Tauri's default would answer ⌘W and
        // friends natively until it does.
        .enable_macos_default_menu(false)
        .manage(AppState::new())
        .manage(WatcherState::new())
        .manage(crate::folder::FolderWatcherState::new())
        .manage(tab_transfer::TabTransferBroker::new())
        // Replaces Tauri's own `asset:` handler so UNC hosts go through
        // `asset_protocol`'s trust rule. Registering the scheme here is what
        // suppresses the built-in one.
        .register_asynchronous_uri_scheme_protocol("asset", |ctx, request, responder| {
            let scope = ctx.app_handle().asset_protocol_scope();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(asset_protocol::respond(&request, &|path| {
                    scope.is_allowed(path)
                }));
            });
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            window_runtime::handle_single_instance(app, args, cwd);
        }))
        // After single-instance, which ends a second launch in its setup, and
        // before window-state reads its file: adoption moves files, geometry
        // included, and only the instance that stays may touch them.
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("launch-session")
                .setup(|app, _| {
                    window_runtime::adopt_remembered_window(app);
                    Ok(())
                })
                .build(),
        )
        .plugin(tauri_plugin_prevent_default::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filename(crate::portable::window_state_file())
                .with_state_flags(window_runtime::geometry_flags())
                // No `map_label`: a secondary window keeps its label across
                // relaunches, so each one gets its own size and position back.
                // ponytail: entries of windows that never come back stay in
                // the plugin's file (~200 bytes each, no removal API); prune it
                // before the plugin loads if that ever matters.
                .build(),
        )
        .setup(move |app| {
            specta.mount_events(app);
            setup(app)
        })
        .invoke_handler(invoke_handler)
        .on_window_event(window_runtime::handle_window_event)
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                window_runtime::save_window_geometry(app_handle);
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                for path in opened_file_paths(urls) {
                    window_runtime::forget_command_line_open(app_handle, &path);
                    window_runtime::deliver_opened_path(app_handle, path);
                }
            }
        });
}

/// Every command and Rust-emitted event the frontend can reach. Tauri dispatches
/// through it, and the `export_bindings` test writes the same list to
/// `src/lib/bindings.ts`, so a command or event renamed or retyped on one side
/// is a TypeScript error on the other.
fn bindings_builder() -> tauri_specta::Builder<tauri::Wry> {
    tauri_specta::Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            commands::clipboard_write_text,
            commands::clipboard_write_image,
            commands::clipboard_read_text,
            commands::clipboard_read_table,
            commands::clipboard_read_image,
            commands::clipboard_read_file_list,
            commands::open_markdown_preview,
            commands::render_markdown,
            commands::markdown_semantic_spans,
            commands::markdown_outline,
            window_runtime::send_markdown_path,
            commands::read_file_content_checked,
            commands::canonicalize_path,
            commands::read_file_as_data_url,
            commands::save_file_content,
            commands::export_pdf_windows,
            commands::print_pdf,
            commands::is_win11,
            commands::open_file_folder,
            commands::is_launchable_path,
            commands::rename_file,
            commands::watch_file,
            window_runtime::unwatch_file,
            crate::folder::read_folder_entries,
            crate::folder::watch_folder,
            crate::folder::unwatch_folder,
            crate::folder::unwatch_all_folders,
            window_runtime::show_window,
            commands::save_theme,
            commands::get_system_fonts,
            commands::get_os_type,
            commands::self_update_supported,
            commands::fetch_vscode_theme,
            commands::get_saved_vscode_themes,
            commands::read_vscode_theme,
            commands::install_vscode_theme,
            commands::delete_vscode_theme,
            commands::save_image,
            commands::copy_file_to_img,
            commands::copy_file,
            commands::list_directory_contents,
            tab_transfer::stage_detached_tab,
            tab_transfer::claim_detached_tab,
            tab_transfer::complete_detached_tab,
            tab_transfer::cancel_detached_tab,
            tab_transfer::refresh_detached_tab,
            window_runtime::create_transfer_window,
            window_runtime::open_files_in_new_window,
            window_runtime::set_window_meta,
            window_runtime::set_window_files,
            window_runtime::windows_restored,
            window_runtime::list_viewer_windows,
            window_runtime::is_window_tag_taken,
            window_runtime::offer_tab_to_window,
            window_runtime::focus_window,
            window_runtime::take_command_line_open,
            window_runtime::path_is_missing,
            window_runtime::list_pinned_tags,
            window_runtime::save_pinned_tag,
            window_runtime::update_pinned_tag,
            window_runtime::rename_pinned_tag,
            window_runtime::remove_pinned_tag,
            window_runtime::save_window_state,
            window_runtime::load_window_state,
            window_runtime::clear_window_state,
            window_runtime::forget_window_state,
            window_runtime::reopen_remembered_windows,
            window_runtime::save_unsaved_recovery,
            window_runtime::claim_unsaved_recovery,
            window_runtime::clear_unsaved_recovery,
            window_runtime::set_quitting,
            window_runtime::keeps_unsaved_on_close,
            window_runtime::save_restore_progress,
            window_runtime::load_restore_progress,
            window_runtime::clear_restore_progress,
        ])
        .events(collect_events![
            crate::folder::FolderChanged,
            window_runtime::FileChanged,
            window_runtime::FilePath,
            window_runtime::WindowsRestored,
            window_runtime::TabTransferOffer,
            tab_transfer::TabTransferClaimed,
        ])
        // Vocabulary the frontend matches against, so it has one definition.
        .constant("UNMAPPABLE_CODE", crate::fs_safety::UNMAPPABLE_CODE)
        .constant("BULLET_MARKER", crate::markdown::BULLET_MARKER)
        .constant("ORDERED_MARKER", crate::markdown::ORDERED_MARKER)
        .constant("TASK_BOX", crate::markdown::TASK_BOX)
        .constant(
            "MARKDOWN_LINK_EXTENSIONS",
            crate::markdown::MARKDOWN_LINK_EXTENSIONS,
        )
        // Commands reject with their error string, as `invoke` always did.
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        // One type per Rust type: a command type is either only returned or
        // round-trips unchanged, so separate serialize/deserialize shapes add
        // nothing.
        .disable_serde_phases()
}

/// Builds the launch window and hands it the launch's first file.
fn setup<R: Runtime>(app: &mut tauri::App<R>) -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();

    let mut window_builder = tauri::WebviewWindowBuilder::new(
        app,
        window_runtime::LAUNCH_LABEL,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Markpad")
    .inner_size(900.0, 650.0)
    .min_inner_size(400.0, 300.0)
    .visible(false)
    // Not `.focused(false)`: on a window built hidden it leaves WebView2
    // on Windows with no drop target, so every file dragged in is
    // refused (#768, tauri-apps/wry#1639). tao also keeps applying it
    // after the first show, so minimizing a maximized window flashes it
    // at its restored size (#776, tauri-apps/tao#1338). `show_window` skipping
    // `set_focus` is what keeps a cold start from stealing focus.
    // Shadow left on from the start: window-state restores the size while
    // the window is built, and a shadow switched on afterwards turns the
    // Windows resize frame into lost client area on every launch (#1077).
    .resizable(true);

    // Only center on first launch; once window-state has saved geometry for
    // the launch window, let the plugin restore the last position and size.
    if !window_runtime::has_saved_window_geometry(app.handle(), window_runtime::LAUNCH_LABEL) {
        window_builder = window_builder.center();
    }

    #[cfg(target_os = "macos")]
    {
        window_builder = window_builder
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    #[cfg(not(target_os = "macos"))]
    {
        window_builder = window_builder.decorations(false);
    }

    if let Some(dir) = crate::portable::webview_dir() {
        window_builder = window_builder.data_directory(dir);
    }

    let window = window_builder.build()?;

    let config_dir = crate::portable::config_dir(app.handle())?;
    let theme_path = config_dir.join("theme.txt");
    let theme_pref = fs::read_to_string(theme_path).unwrap_or_else(|_| "system".to_string());

    // An APPEARANCE, written by `save_theme` — see the note there. It
    // used to be the raw theme setting, which meant every `vscode:<name>`
    // theme landed in the fallback arm below and asked the OS instead: a
    // dark VS Code theme on a light desktop flashed a white window on
    // every launch. A file left over from that older format still lands
    // there, and self-corrects as soon as the frontend applies its theme.
    let bg_color = match commands::Appearance::from_saved(&theme_pref) {
        commands::Appearance::Dark => Some(tauri::window::Color(24, 24, 24, 255)),
        commands::Appearance::Light => Some(tauri::window::Color(253, 253, 253, 255)),
        commands::Appearance::System => {
            if let Ok(t) = window.theme() {
                match t {
                    tauri::Theme::Dark => Some(tauri::window::Color(24, 24, 24, 255)),
                    _ => Some(tauri::window::Color(253, 253, 253, 255)),
                }
            } else {
                Some(tauri::window::Color(253, 253, 253, 255))
            }
        }
    };

    let _ = window.set_background_color(bg_color);

    // Same vetting as `send_markdown_path`, which reads the same argv:
    // the frontend consumes BOTH channels, so a path this one lets
    // through reaches `loadMarkdown` no matter what the other decides.
    //
    // Not sent here when a window the launch reopens is restoring it: then
    // it belongs in that window, and `send_markdown_path` routes it there
    // (#1029). Sending it here as well opened a second copy in this one.
    let startup_files = window_runtime::command_line_paths(
        app.handle(),
        &args,
        &std::env::current_dir().unwrap_or_default(),
    );

    if let Some(path) = startup_files
        .first()
        .filter(|path| !window_runtime::reopened_window_restores(app.handle(), path))
    {
        let _ = window_runtime::FilePath(path.clone()).emit(&window);
        window_runtime::bring_to_front(&window);
    }

    Ok(())
}

/// The file paths in a macOS open-document event, every one of them.
#[cfg(target_os = "macos")]
fn opened_file_paths(urls: Vec<tauri::Url>) -> Vec<String> {
    urls.into_iter()
        .filter_map(|url| url.to_file_path().ok())
        .map(|path| path.to_string_lossy().to_string())
        .collect()
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn an_open_document_event_yields_every_file_path() {
        let urls = [
            "file:///n/a.md",
            "file:///n/b.md",
            "https://example.com/c.md",
        ]
        .map(|url| tauri::Url::parse(url).unwrap())
        .to_vec();
        assert_eq!(opened_file_paths(urls), vec!["/n/a.md", "/n/b.md"]);
    }
}

#[cfg(test)]
mod bindings_tests {
    /// Writes `src/lib/bindings.ts`. CI runs `cargo test` and then fails on any
    /// diff in that file, so a Rust change without regenerated bindings is red.
    #[test]
    fn export_bindings() {
        super::bindings_builder()
            // `usize`/`u64` lengths and counts, all far below 2^53.
            .dangerously_cast_bigints_to_number()
            .export(
                specta_typescript::Typescript::default(),
                "../src/lib/bindings.ts",
            )
            .expect("export TypeScript bindings");
    }
}
