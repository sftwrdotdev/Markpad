import { save } from '@tauri-apps/plugin-dialog';
import { commands } from '../bindings.js';
import { getMarkdownBodyWithoutFrontMatter, parseFrontMatter } from './frontMatter.js';
import { processMarkdownHtml } from './markdown.js';
import {
	escapeHtml,
	renderStaticFrontMatterPanel,
	resolveExportImagePath,
	rewriteMarkdownHrefForExport,
} from './exportHtml.js';
import { sanitizeMarkdownHtml } from './sanitize.js';
import { renderRichContent, type RichContentLibraries } from './richContent.js';
import {
	absolutizeKatexFontUrls,
	collectUsedKatexFamilies,
	fetchFontDataUrls,
	inlineKatexFontFaces,
	katexFontUrlsToEmbed,
} from './exportFonts.js';
import { MERMAID_PRINT_THEME } from './mermaidPrint.js';
import { normalizePreviewMaxWidth } from './previewWidth.js';
import { hasExportableDocument } from './tabFileActions.js';

/**
 * The Preview settings the live preview wears as inline styles: the font on
 * its article, the rest as variables on `.markdown-container`. Both exports
 * ship the article's children into an element outside that container, so
 * anything not named here stops at the screen (#932). Families are finished
 * `font-family` values; sizes are pixels.
 */
export interface ExportAppearance {
	fontFamily: string;
	fontSize: number;
	codeFontFamily: string;
	codeFontSize: number;
	highlightColor: string;
}

/** `appearance` as the declarations the exported article carries. */
function appearanceDeclarations(appearance: ExportAppearance): [string, string][] {
	return [
		['font-family', appearance.fontFamily],
		['font-size', `${appearance.fontSize}px`],
		['--code-font', appearance.codeFontFamily],
		['--code-font-size', `${appearance.codeFontSize}px`],
		['--highlight-color', appearance.highlightColor],
	];
}

export interface ExportContext {
	rawContent: string;
	tabTitle: string;
	tabPath: string;
	/**
	 * The cap the preview is currently reading at, i.e. the value
	 * `getPreviewContentWidth(settings.previewMaxWidth, isFullWidth)` hands the
	 * live `.markdown-body` as `--preview-max-width`. `null` is full-width mode.
	 * The export follows it rather than carrying a width of its own — see
	 * `exportContentMaxWidth`.
	 */
	contentWidth: number | null;
	appearance: ExportAppearance;
	/** Every Newline Breaks the Line. Off, the export drops the soft `<br>`s the preview hides. */
	newlineBreaks: boolean;
	/** Alternating Table Rows. Off, the exported article gets `table-plain`, as the preview does (#849). */
	tableZebra: boolean;
	/**
	 * Mermaid's theme name for the appearance this export is being made in.
	 * Unlike the PDF route — paper is always white, so that one forces a light
	 * theme — an HTML export deliberately carries the author's theme (see
	 * `exportThemeAttribute` below), so the diagrams have to be baked to match.
	 */
	mermaidTheme: string;
	/**
	 * Stand-ins for tests. Omitted, `renderRichContent` loads what the
	 * document needs through the same per-window instances the preview uses,
	 * so the export gets the same highlight.js language registry and KaTeX.
	 */
	libraries?: RichContentLibraries;
	/** The front-matter panel's heading in the UI language (`frontMatter.properties`). */
	frontMatterTitle?: string;
}

type ExportHtmlResult = {
	path: string;
	embeddedImages: number;
	missingImages: number;
};

export interface PdfExportContext extends ExportContext {
	osType: 'macos' | 'windows' | 'linux' | 'unknown';
	/** The empty `#print-root` article in the viewer's markup, filled here. */
	printRoot: HTMLElement;
	/** Called once the export is committed, after a Windows reader has picked a path. */
	onStart?: () => void;
}

const IMAGE_LOAD_TIMEOUT_MS = 3000;

// An exported file leaves the app: it is opened in the user's default browser
// straight from the export prompt, mailed on, dropped in a shared folder. None
// of the app's own protections travel with it, so it carries its own policy as
// a second, independent line of defence behind the sanitizer — a bug in the
// filter should not be enough to get script into someone else's browser.
//
// Everything an export needs is inline or embedded, so the document needs no
// network privileges beyond images and media. Verified against a real export
// shape in Chrome (both over http: and as a `file://` document, where the meta
// tag is enforced the same way):
//   - `style-src 'unsafe-inline'` keeps the copied stylesheet and the inline
//     `style` attributes (`max-width:100%` on media) working; without it the
//     page loses all layout.
//   - `img-src`/`media-src data:` keeps embedded images and the `mask-image`
//     data URIs in the copied CSS working; `https:`/`http:` keeps images the
//     export deliberately leaves remote working.
//   - the only things the policy blocks are things that were already dead in an
//     exported file: `asset:` URLs left behind by an image that failed to embed,
//     and KaTeX's relative `@font-face` URLs, which 404 without the policy too.
//   - link navigation, `<details>` toggling and text selection are unaffected.
const EXPORT_CSP = [
	"default-src 'none'",
	'img-src data: https: http:',
	'media-src data: https: http:',
	"style-src 'unsafe-inline'",
	'font-src data:',
	"base-uri 'none'",
	"form-action 'none'",
].join('; ');

// The app paints itself from CSS variables that are selected by an attribute on
// the root element: `:root[data-theme="dark"]`, `:root[data-theme="light"]` and
// — for an imported VS Code theme — `:root[data-theme="vscode"]`, whose rule is
// generated into a `<style>` tag and therefore travels with the copied
// stylesheet. Without the attribute on the exported document none of those
// selectors can ever match, so a file exported from a dark or an imported theme
// arrived looking like neither.
//
// `system` is the deliberate exception. It is not a colour, it is the
// instruction "use the colours of the machine I am reading this on", and the
// app implements it by removing the attribute and letting
// `@media (prefers-color-scheme: dark)` decide. An export carrying no attribute
// reproduces exactly that: the same document, the same cascade, resolved
// wherever it is opened. Freezing the exporter's momentary system colour
// instead would produce a file that disagrees with the author's own screen the
// next time their machine switches at sunset.
//
// The value is validated rather than trusted: it is interpolated into markup,
// and `data-theme` is a plain string that a future import path could take from
// a theme file. Anything unexpected degrades to the no-attribute (viewer's
// system) case rather than escaping the attribute's quotes.
const SAFE_EXPORT_THEME = /^[A-Za-z0-9_-]{1,32}$/;

export function exportThemeAttribute(theme: string | null | undefined): string {
	if (typeof theme !== 'string' || !SAFE_EXPORT_THEME.test(theme)) return '';
	return ` data-theme="${theme}"`;
}

export interface ExportDocumentInput {
	/** `document.documentElement.dataset.theme`, i.e. undefined for `system`. */
	theme: string | null | undefined;
	title: string;
	/** The app's own stylesheets, already serialised. */
	styles: string;
	/** The finished `.markdown-body` content. */
	articleHtml: string;
	/** See `ExportContext.contentWidth` and `exportContentMaxWidth`. */
	contentWidth: number | null;
	appearance: ExportAppearance;
	/** See `ExportContext.tableZebra`. */
	tableZebra: boolean;
}

/**
 * The `max-width` an exported `.markdown-body` is given.
 *
 * The export used to hard-code `900px`, which was nobody's number: not the
 * user's Preview → Max width (#346–#349, renamed in #456), and not even the
 * app's own default of 880. So a document read at 640 or at 1600 arrived at
 * 900 regardless, and the setting that governs every other rendering of the
 * same document silently stopped at the file dialog. It follows the setting
 * now: one source of truth, and what leaves the app is the measure it was
 * written and read at.
 *
 * `null` is full-width mode, and it becomes `none` rather than the preview's
 * `100%`. The two are equivalent for this element — `.markdown-body` is a block
 * child of `<body>`, so a percentage cap resolves to the width it already has —
 * but `none` says the intended thing without depending on that reasoning, and
 * it cannot interact with `box-sizing` the way a percentage can. `margin: 0
 * auto` then centres nothing (there is no slack to distribute) and the page
 * margin padding still holds the text off the window edge.
 *
 * The value is normalized here rather than trusted, because this is the seam
 * where it stops being a number and becomes a CSS declaration: `previewMaxWidth`
 * is restored from localStorage, and a corrupted or hand-edited key must not be
 * able to interpolate itself raw into the exported stylesheet. An unusable value
 * degrades to the app default the same way the preview's does.
 */
export function exportContentMaxWidth(contentWidth: number | null): string {
	return contentWidth === null ? 'none' : `${normalizePreviewMaxWidth(contentWidth)}px`;
}

/**
 * Assembles the single file that leaves the app. Kept separate from
 * `exportAsHtml` (which owns the file dialog, the renderer round trip and the
 * image embedding) so the shape of the artefact can be asserted directly.
 */
export function buildExportDocument(input: ExportDocumentInput): string {
	// Named, not embedded: a reader without a family gets its fallback. A
	// family name is free text, and `</style>` inside it would end the block it
	// is written into, so `<` goes in as the CSS escape for the same character.
	const appearance = appearanceDeclarations(input.appearance)
		.map(([property, value]) => `\t${property}: ${value.replace(/</g, '\\3c ')};`)
		.join('\n');
	return `<!DOCTYPE html>
<html lang="en"${exportThemeAttribute(input.theme)}>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(input.title || 'Export')}</title>
<style>
${input.styles}
html, body {
	overflow: auto !important;
	height: auto !important;
	min-height: 100vh;
	background-color: var(--color-canvas-default, #ffffff);
	margin: 0;
	padding: 0;
}
.markdown-body {
	max-width: ${exportContentMaxWidth(input.contentWidth)};
${appearance}
	margin: 0 auto;
	height: auto !important;
	overflow: visible !important;
	min-height: 100%;
}
@media screen {
	.markdown-body {
		padding: var(--page-margin, 1cm) !important;
	}
}
/* The copied print sheet hides everything outside #app, because the app prints
   #print-root inside it. An exported file has no #app: its article is the page.
   The :not(#app) is there for weight, to outrank that rule. Its padding is left
   to the print sheet, so paper gets the same margins as the app's PDF; the
   screen rule above uses the same margin, so the file looks the same both ways. */
@media print {
	body > .markdown-body:not(#app) {
		display: block !important;
	}
}
.lang-label {
	display: none !important;
}
.export-frontmatter-panel {
	margin: 0 0 24px 0;
}
.export-frontmatter-panel .frontmatter-grid {
	display: grid;
	grid-template-columns: max-content minmax(0, 1fr);
	gap: 8px 16px;
	padding: 12px 0 0 0;
}
.export-frontmatter-panel .frontmatter-key {
	color: var(--color-fg-muted, #57606a);
	font-weight: 600;
}
.export-frontmatter-panel .frontmatter-tags {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
}
.export-frontmatter-panel .frontmatter-tag {
	border: 1px solid var(--color-border-default, #d0d7de);
	border-radius: 999px;
	padding: 2px 8px;
	background: var(--color-neutral-muted, rgba(175, 184, 193, 0.2));
}
.markdown-body pre {
	white-space: pre-wrap !important;
	word-break: break-word !important;
}
/* Nothing in an exported file can open a fold: the policy above forbids
   script, and the app's toggles are not there to click. A section that ships
   collapsed therefore ships unreadable — its text is in the file, clipped to
   zero height at zero opacity, with nothing that could ever reveal it.
   Heading folds arrive open already (the render above is handed an empty fold
   state); a callout written as "> [!note]-" carries its collapsed state in the
   markup itself and has to be opened here. The print/PDF route takes the same
   position from the other side, in the @media print block of styles.css. */
.foldable-content-wrapper.is-collapsed {
	height: auto !important;
	opacity: 1 !important;
	overflow: visible !important;
}
.markdown-alert-content.is-collapsed {
	grid-template-rows: minmax(0, 1fr) !important;
	opacity: 1 !important;
	overflow: visible !important;
}
.foldable-content-wrapper .content-inner,
.markdown-alert-content .content-inner {
	overflow: visible !important;
}
.header-fold-icon,
.callout-fold-icon {
	display: none !important;
}
</style>
</head>
<body>
<article class="markdown-body${input.tableZebra ? '' : ' table-plain'}">
${input.articleHtml}
</article>
</body>
</html>`;
}

/**
 * Runs the preview's renderer over the detached export DOM.
 *
 * Placed *after* `sanitizeMarkdownHtml` on purpose, and the document-level
 * filter is deliberately not run again afterwards. Two reasons, and they point
 * the same way:
 *
 *   - The filter's job is to see the untrusted document, which it already did:
 *     everything added from here on is markup Markpad's own libraries generate.
 *     highlight.js re-emits the code block as escaped text; KaTeX builds nodes
 *     itself and runs with its default `trust: false`, so `\href`, `\url` and
 *     `\includegraphics` are inert; Mermaid's SVG goes through
 *     `sanitizeDiagramSvg`, the same filter the preview uses.
 *   - Running the document policy over Mermaid's SVG would destroy it.
 *     `MARKDOWN_SANITIZE_CONFIG` sets `FORBID_TAGS: ['style']`, and Mermaid
 *     ships every diagram's fills, strokes and label colours as a `<style>`
 *     inside the SVG. Strip it and the diagram arrives as an unstyled skeleton.
 *
 * That `<style>` is the one genuinely new thing an export now carries, so it is
 * worth being explicit about why it is acceptable here:
 *
 *   - It is namespaced. Mermaid compiles the block through stylis with a
 *     middleware that prefixes every rule with `#<svg-id>` and drops any at-rule
 *     outside a small allowlist (`@import` and `@font-face` are removed). The
 *     id is one Markpad generates, not one the document chose. So the block
 *     cannot restyle anything outside its own diagram, and cannot pull in a
 *     remote stylesheet or font.
 *   - It is not a new capability. A diagram's `classDef` declarations do reach
 *     the block, so a hostile document could in principle land a
 *     `url(https://…)` in it and have the exported file phone home when opened.
 *     But the export already leaves remote `<img src="https://…">` exactly as
 *     the author wrote it, and the export CSP allows `img-src https: http:`
 *     precisely so those keep working. A document that wants to beacon on open
 *     can already do it in one line of Markdown, with no diagram involved.
 *   - The exported file is a *less* privileged place for it than the preview,
 *     which has been injecting this same `<style>` into the app's live document
 *     since diagrams were added. There, `<style>` is worth forbidding at the
 *     document level (it can hide the title bar); in a standalone file whose
 *     entire content is the user's own document, there is nothing to hide.
 */
async function renderExportRichContent(root: HTMLElement, ctx: ExportContext): Promise<void> {
	try {
		await renderRichContent({
			// One root, and always the whole thing: an exported file is a string,
			// so there is no previous DOM to keep any of. The preview's split from
			// this — same render, same filter, same detached parse, then either
			// serialize it or patch it into the article block by block, which is
			// `previewPatch.ts`.
			roots: [root],
			libraries: ctx.libraries,
			mermaidTheme: ctx.mermaidTheme,
			onError: (error) => console.error('Rich content failed to render for HTML export', error),
			// `onCopyCode` is deliberately not passed: an exported file cannot
			// run script, so the language label there is a static label rather
			// than a copy button that silently does nothing.
		});
	} catch (error) {
		// An export that ships the raw block is worse than one that does not,
		// but it is much better than an export that never happens.
		console.error('Failed to render rich content for HTML export', error);
	}
}

async function buildExportArticle(
	ctx: ExportContext,
	// A file that leaves the app has to carry its images; one printed from this
	// window does not, and `asset:` resolves here exactly as it does in the
	// preview. Base64 of every image in the document, for paper, is a cost with
	// nothing on the other side of it.
	{ embedImages = true }: { embedImages?: boolean } = {},
): Promise<{ root: HTMLElement; embeddedImages: number; missingImages: number }> {
	const body = getMarkdownBodyWithoutFrontMatter(ctx.rawContent);
	const rendered = await commands.renderMarkdown(body, null);
	// The export used to write `rendered` to disk untouched. comrak runs with
	// `unsafe_ = true`, so a script the preview had filtered out was still live
	// in the exported file — and the exported file has no CSP of the app's, gets
	// opened in the user's default browser straight from the export prompt, and
	// gets forwarded to other people. Sanitize here, at the seam where the
	// untrusted document enters the pipeline, rather than after
	// `processMarkdownHtml`: everything that function emits (fold wrappers,
	// chevron SVGs, callout containers, `<video>`/`<audio>` replacements) plus
	// the front-matter panel below is markup Markpad builds itself, and running
	// the filter over our own output only creates a way for a future tightening
	// of the policy to silently delete parts of the export. Nothing downstream
	// can reintroduce untrusted markup: `processMarkdownHtml` parses with
	// DOMParser (inert — no script execution, no resource loads) and only ever
	// assigns `innerHTML` from its own constant SVG strings.
	const safeHtml = sanitizeMarkdownHtml(rendered);
	// No collapsed headers, ever. An export is the act of handing the document
	// to someone who does not have the app, the fold state or a way to open one,
	// so every section ships expanded — a fold is a reading convenience of this
	// session, not part of the document. The print/PDF path is held to the same
	// rule from the other end (see the `@media print` block in styles.css, which
	// un-collapses folds instead of clipping them to zero height), so the two
	// export routes cannot disagree about what is in the file.
	const processed = processMarkdownHtml(safeHtml, ctx.tabPath, new Set());
	const wrapper = document.createElement('div');
	wrapper.innerHTML = renderStaticFrontMatterPanel(parseFrontMatter(ctx.rawContent), ctx.frontMatterTitle) + processed;

	// Highlight, typeset and draw before the link and image passes, so those see
	// the markup that actually ships. The renderer works on this detached
	// element exactly as it works on the live preview: nothing an exported file
	// contains can be produced by the file itself, because the policy above
	// grants it no script privilege, so all of it has to be baked in here.
	await renderExportRichContent(wrapper, ctx);

	if (!ctx.newlineBreaks) {
		for (const br of Array.from(wrapper.querySelectorAll('br.softbreak'))) br.remove();
	}

	for (const link of Array.from(wrapper.querySelectorAll('a[href]'))) {
		const href = link.getAttribute('href');
		if (!href) continue;
		link.setAttribute('href', rewriteMarkdownHrefForExport(href));
	}

	let embeddedImages = 0;
	let missingImages = 0;
	for (const img of embedImages ? Array.from(wrapper.querySelectorAll('img[src]')) : []) {
		const src = img.getAttribute('src');
		if (!src) continue;

		const localPath = resolveExportImagePath(src, ctx.tabPath);
		if (!localPath) continue;

		try {
			const dataUrl = await commands.readFileAsDataUrl(localPath);
			img.setAttribute('src', dataUrl);
			embeddedImages += 1;
		} catch (e) {
			missingImages += 1;
			img.setAttribute('data-markpad-export-missing-src', src);
			console.warn('Failed to embed image for HTML export', localPath, e);
		}
	}

	return {
		root: wrapper,
		embeddedImages,
		missingImages,
	};
}

/**
 * Replaces KaTeX's `@font-face` rules in the copied stylesheet with the fonts
 * the finished article actually references, inline as data URIs, and deletes
 * the rest. See `exportFonts.ts` for why this is now worth doing and why it is
 * done per family. A document with no math loses ~5 KB of dead rules and gains
 * nothing else.
 */
async function embedExportFonts(styles: string, root: HTMLElement): Promise<string> {
	try {
		const usedFamilies = collectUsedKatexFamilies(root, styles);
		const dataUrls = usedFamilies.size
			? await fetchFontDataUrls(katexFontUrlsToEmbed(styles, usedFamilies))
			: new Map<string, string>();
		return inlineKatexFontFaces(styles, usedFamilies, dataUrls);
	} catch (error) {
		// Worst case the export keeps the rules it has always had, which resolve
		// to nothing next to the file. That is the pre-existing behaviour, not a
		// regression, and it must not cost the user the export.
		console.error('Failed to embed export fonts', error);
		return styles;
	}
}

export async function exportAsHtml(ctx: ExportContext): Promise<ExportHtmlResult | null> {
	if (!hasExportableDocument(ctx.rawContent)) return null;

	const defaultName = ctx.tabPath ? ctx.tabPath.replace(/\.[^.]+$/, '.html') : 'export.html';

	const selected = await save({
		filters: [{ name: 'HTML', extensions: ['html', 'htm'] }],
		defaultPath: defaultName,
	});
	if (!selected) return null;

	let styles = '';
	for (const sheet of document.styleSheets) {
		try {
			for (const rule of sheet.cssRules) {
				// The stylesheet's own URL is the base KaTeX's relative font
				// sources resolve against, and it is only available here.
				styles += absolutizeKatexFontUrls(rule.cssText, sheet.href) + '\n';
			}
		} catch {
			// cross-origin sheets
		}
	}

	const article = await buildExportArticle(ctx);
	styles = await embedExportFonts(styles, article.root);

	const fullHtml = buildExportDocument({
		theme: document.documentElement.dataset.theme,
		title: ctx.tabTitle,
		styles,
		articleHtml: article.root.innerHTML,
		contentWidth: ctx.contentWidth,
		appearance: ctx.appearance,
		tableZebra: ctx.tableZebra,
	});

	try {
		await commands.saveFileContent(selected, fullHtml, 'UTF-8');
		return {
			path: selected,
			embeddedImages: article.embeddedImages,
			missingImages: article.missingImages,
		};
	} catch (e) {
		console.error('Failed to export HTML', e);
		return null;
	}
}

/**
 * Prints the same article the HTML export writes to disk.
 *
 * The PDF used to be `window.print()` over the live window, so the paper was
 * whatever was on screen — title bar, tab strip, splitter, find highlights,
 * fold state, screen theme — and `@media print` was a list of app parts being
 * subtracted back out, one entry longer with every new part. Fifteen issues
 * over five months were that list missing an entry (#668). Now the document is
 * rendered from `rawContent` into `#print-root`, the print sheet reveals that
 * element and hides the rest of the body, and a new UI part cannot reach paper
 * at all.
 *
 * `printRoot` is handed in rather than created here: it lives in the viewer's
 * markup, where the component's own `.markdown-body` rules reach it.
 */
/**
 * Resolves to the written file on Windows, where the app writes it. Elsewhere
 * the print sheet owns the path, so there is none to report.
 */
export async function exportAsPdf(ctx: PdfExportContext): Promise<string | null> {
	// Windows writes the file itself, so it asks for the path first: a reader
	// who cancels the dialog should not have waited for a render.
	let windowsTarget = '';
	if (ctx.osType === 'windows') {
		const defaultName = ctx.tabPath ? ctx.tabPath.replace(/\.[^.]+$/, '.pdf') : 'export.pdf';
		const selected = await save({
			filters: [{ name: 'PDF', extensions: ['pdf'] }],
			defaultPath: defaultName,
		});
		if (!selected) return null;
		windowsTarget = selected;
	}
	ctx.onStart?.();

	// Whatever the last export left behind, this one starts empty.
	ctx.printRoot.replaceChildren();

	// Paper is white whatever the screen is wearing, so the diagrams are drawn
	// for paper. The rest of the appearance comes from the light palette
	// `#print-root` carries in styles.css.
	const article = await buildExportArticle(
		{ ...ctx, mermaidTheme: MERMAID_PRINT_THEME },
		{ embedImages: false },
	);
	ctx.printRoot.replaceChildren(...Array.from(article.root.childNodes));
	ctx.printRoot.style.setProperty('--preview-max-width', exportContentMaxWidth(ctx.contentWidth));
	ctx.printRoot.classList.toggle('table-plain', !ctx.tableZebra);
	for (const [property, value] of appearanceDeclarations(ctx.appearance)) {
		ctx.printRoot.style.setProperty(property, value);
	}

	// Taken down when the printing is over, not when the command returns:
	// `print_pdf` opens the platform's print sheet and comes back while it is
	// still up, so clearing the article in a `finally` would race the sheet for
	// the page it is about to render — and losing that race prints nothing at
	// all. `afterprint` is the event that actually says the job is done; a
	// platform that never sends it leaves the article mounted, hidden, until
	// the next export replaces it.
	window.addEventListener('afterprint', () => ctx.printRoot.replaceChildren(), { once: true });

	// Print before the images have decoded and they arrive on paper as empty
	// boxes — the failure that made a screen-printed PDF look plausible and
	// ship half a document.
	await waitForImages(ctx.printRoot);
	if (ctx.osType !== 'windows') {
		await commands.printPdf();
		return null;
	}
	await commands.exportPdfWindows(windowsTarget);
	return windowsTarget;
}

/** Resolves when every image in `root` has loaded, failed, or run out of time. */
async function waitForImages(root: HTMLElement): Promise<void> {
	const pending = Array.from(root.querySelectorAll('img')).filter((img) => !img.complete);
	if (pending.length === 0) return;
	await Promise.race([
		Promise.all(
			pending.map(
				(img) =>
					new Promise<void>((resolve) => {
						img.addEventListener('load', () => resolve(), { once: true });
						img.addEventListener('error', () => resolve(), { once: true });
					}),
			),
		),
		// An unreachable image must not hold the export open indefinitely: a
		// document printed without one picture beats a menu item that does
		// nothing.
		new Promise<void>((resolve) => setTimeout(resolve, IMAGE_LOAD_TIMEOUT_MS)),
	]);
}
