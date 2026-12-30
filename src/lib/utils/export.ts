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

const EXPORT_CSP = [
	"default-src 'none'",
	'img-src data: https: http:',
	'media-src data: https: http:',
	"style-src 'unsafe-inline'",
	'font-src data:',
	"base-uri 'none'",
	"form-action 'none'",
].join('; ');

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
.code-block-copy,
.code-block-toggle {
	display: none !important;
}
.code-block-header {
	cursor: default !important;
}
.code-block-shell.is-collapsed > .code-block-body {
	grid-template-rows: minmax(0, 1fr) !important;
	opacity: 1 !important;
	visibility: visible !important;
	overflow: visible !important;
	pointer-events: auto !important;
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

async function renderExportRichContent(root: HTMLElement, ctx: ExportContext): Promise<void> {
	try {
		await renderRichContent({
			roots: [root],
			libraries: ctx.libraries,
			mermaidTheme: ctx.mermaidTheme,
			onError: (error) => console.error('Rich content failed to render for HTML export', error),
		});
	} catch (error) {
		console.error('Failed to render rich content for HTML export', error);
	}
}

async function buildExportArticle(
	ctx: ExportContext,
	{ embedImages = true }: { embedImages?: boolean } = {},
): Promise<{ root: HTMLElement; embeddedImages: number; missingImages: number }> {
	const body = getMarkdownBodyWithoutFrontMatter(ctx.rawContent);
	const rendered = await commands.renderMarkdown(body, null);
	const safeHtml = sanitizeMarkdownHtml(rendered);
	const processed = processMarkdownHtml(safeHtml, ctx.tabPath, new Set());
	const wrapper = document.createElement('div');
	wrapper.innerHTML = renderStaticFrontMatterPanel(parseFrontMatter(ctx.rawContent), ctx.frontMatterTitle) + processed;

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

async function embedExportFonts(styles: string, root: HTMLElement): Promise<string> {
	try {
		const usedFamilies = collectUsedKatexFamilies(root, styles);
		const dataUrls = usedFamilies.size
			? await fetchFontDataUrls(katexFontUrlsToEmbed(styles, usedFamilies))
			: new Map<string, string>();
		return inlineKatexFontFaces(styles, usedFamilies, dataUrls);
	} catch (error) {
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

export async function exportAsPdf(ctx: PdfExportContext): Promise<string | null> {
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

	ctx.printRoot.replaceChildren();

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

	window.addEventListener('afterprint', () => ctx.printRoot.replaceChildren(), { once: true });

	await waitForImages(ctx.printRoot);
	if (ctx.osType !== 'windows') {
		await commands.printPdf();
		return null;
	}
	await commands.exportPdfWindows(windowsTarget);
	return windowsTarget;
}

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
		new Promise<void>((resolve) => setTimeout(resolve, IMAGE_LOAD_TIMEOUT_MS)),
	]);
}