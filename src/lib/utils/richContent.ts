import DOMPurify from 'dompurify';
import {
	fillDiagramTemplate,
	lookupDiagramTemplate,
	storeDiagramTemplate,
	templateDiagramSvg,
} from './diagramCache.js';
import {
	mermaidConfig,
	readDiagramSource,
	readDiagramTheme,
	rememberDiagramSource,
} from './mermaidPrint.js';
import { invalidateAnchorMemos } from './previewAnchor.js';
import { codeBlockStartLine } from './previewEdit.js';
import { highlightedCode, renderedMath } from './richContentCache.js';

/**
 * The one implementation of "turn rendered Markdown into the thing the user
 * actually wants to look at": syntax highlighting, KaTeX, Mermaid diagrams.
 *
 * It used to live inside `MarkdownViewer.svelte`, closed over the component's
 * lazily imported libraries and the live preview element, and could therefore
 * only ever run on screen. The HTML export ran the same
 * `render_markdown → sanitize → processMarkdownHtml` pipeline and then stopped,
 * so an exported document arrived with `E = mc^2` as literal LaTeX, code blocks
 * with no highlighting, and diagrams as `<pre><code class="language-mermaid">`
 * source. The thing the export exists for — handing the document to somebody
 * who does not have Markpad — was exactly the case that got the raw text.
 *
 * There was a second copy of this in `markdown.ts` once. It drifted (it had
 * lost `rememberDiagramSource`, which the PDF path needs) and was deleted in
 * #397. So the fix is not another copy: it is this module, which the preview and
 * the export both call, on a live element and on a detached one respectively.
 * Nothing here reaches for a global element or a global document — everything
 * comes from `root` — because a detached `<div>` is a first-class caller.
 */

/**
 * The delimiters KaTeX's auto-renderer is allowed to look for.
 *
 * Every one of them is a spelling CommonMark cannot produce. That is the whole
 * specification: this scanner runs over comrak's *output*, where an explicitly
 * escaped `\$\$x\$\$` and a real `$$x$$` are the same eight bytes, so any
 * `$`-based entry here silently overrules the reader. `$$` used to be in this
 * list, and a `\$\$…\$\$` written to mean "I want literal dollar signs" came
 * out typeset.
 *
 * `\(` and `\[` reach this point only because `processMarkdownHtml` mints
 * them — comrak eats a user-typed `\(` long before the preview exists. So the
 * set rendered here is exactly the set `src/lib/utils/markdown.ts` decided on,
 * and that set is what scripts/preview.render.test.ts holds against the
 * backend's. Adding a delimiter Markdown *can* spell reopens the gap.
 */
export const MATH_DELIMITERS = [
	{ left: '\\(', right: '\\)', display: false },
	{ left: '\\[', right: '\\]', display: true },
];

export interface RichContentLibraries {
	hljs: any;
	katex: any;
	renderMathInElement: any;
	mermaid: any;
}

/**
 * One library, imported the first time a document needs it and kept for the
 * window. `loaded` is the synchronous answer once it has landed, so a pass
 * over a document that needs nothing new does not yield to the event loop.
 * A failed import is not cached: the next render asks again.
 */
function lazyLibrary<T>(load: () => Promise<T>) {
	let promise: Promise<T> | null = null;
	const library = {
		loaded: null as T | null,
		load(): Promise<T> {
			promise ??= load().then(
				(value) => (library.loaded = value),
				(error) => {
					promise = null;
					throw error;
				},
			);
			return promise;
		},
	};
	return library;
}

/**
 * Each library is loaded only when the document holds something it renders,
 * and separately, so a plain-text document loads none of them and code is
 * highlighted without waiting for Mermaid. The preview and the export share
 * these instances, so an export cannot end up with a differently configured
 * KaTeX or a different highlight.js language registry than the preview.
 *
 * highlight.js is its `common` build (~36 languages); any other fenced
 * language is fetched by `loadLanguages` when a block names it.
 */
const highlighter = lazyLibrary(async () => {
	const hljs = ((await import('highlight.js/lib/common')) as any).default;
	try {
		// The ES build by path: the package's `browser` field names a script that
		// expects a global `hljs`, and Vite since 8.0.10 follows it (#1057).
		((await import('highlightjs-svelte/dist/index.mjs')) as any).default(hljs);
	} catch (e) {
		console.error('svelte hljs error', e);
	}
	return hljs;
});

const mathLibraries = lazyLibrary(async () => {
	const katex = ((await import('katex')) as any).default;
	// `copy-tex` used to be loaded here too. It installs its own document
	// `copy` listener, which fires only when the selection contains math and
	// rewrites both clipboard flavours from a fragment of its own — undoing
	// the preview's own copy handling for exactly those selections (#674).
	// Its two worthwhile behaviours, whole-formula expansion and TeX as the
	// plain text, are implemented in `utils/previewCopy.ts` instead, where
	// they apply to one copy path rather than a second one.
	// The bare `katex/contrib/…` subpaths, not `katex/dist/contrib/….js`:
	// KaTeX publishes every file twice, `.mjs` behind the `import` condition
	// and `.js` (CommonJS, `require("katex")`) behind `require`. Ask for the
	// `.js` and the bundler hands it the CommonJS copy of KaTeX — a second
	// parser with its own macro table — so mhchem registered `\ce` on a
	// KaTeX the preview never calls, and `$$\ce{…}$$` came out as a parse
	// error (#745). The subpath resolves to the `.mjs`, which imports
	// `../katex.mjs`: the same module `import('katex')` above returned.
	const [autoRenderModule] = await Promise.all([
		import('katex/contrib/auto-render'),
		import('katex/contrib/mhchem'),
	]);
	return { katex, renderMathInElement: (autoRenderModule as any).default };
});

const diagrams = lazyLibrary(async () => ((await import('mermaid')) as any).default);

const LANGUAGE_DIR = '/node_modules/highlight.js/es/languages/';

/**
 * Every highlight.js grammar, as a lazy import per file. A function so the
 * `import.meta.glob` — which only Vite understands — is never evaluated when a
 * test injects its own libraries under `node --test`.
 */
function languageFiles(): Record<string, () => Promise<unknown>> {
	return import.meta.glob(['/node_modules/highlight.js/es/languages/*.js', '!**/*.js.js'], {
		import: 'default',
	});
}

const requestedLanguages = new Set<string>();
let everyLanguage: Promise<unknown> | null = null;

/**
 * Registers the grammars `names` need that the `common` build lacks, or
 * returns null when there are none, so the caller only awaits a real load.
 *
 * A name is first tried as a file name (`dockerfile`). One that is not a file
 * is an alias (`docker`, `ps1`) or no language at all, and only the grammars
 * themselves know their aliases, so every grammar is registered once.
 * ponytail: the alias case loads all ~190 grammars once per window; a static
 * alias table is the upgrade if that shows up. A grammar's `subLanguage` that
 * is not loaded renders as plain text inside it.
 */
function loadLanguages(hljs: any, names: Iterable<string>): Promise<unknown> | null {
	const files = languageFiles();
	const register = async (name: string, load: () => Promise<unknown>) => {
		if (!hljs.getLanguage(name)) hljs.registerLanguage(name, await load());
	};
	const missing = [...names]
		.map((name) => name.toLowerCase())
		.filter((name) => !hljs.getLanguage(name) && !requestedLanguages.has(name));
	if (missing.length === 0) return null;
	for (const name of missing) requestedLanguages.add(name);
	const direct = missing.filter((name) => files[`${LANGUAGE_DIR}${name}.js`]);
	return Promise.all(direct.map((name) => register(name, files[`${LANGUAGE_DIR}${name}.js`]))).then(() => {
		if (missing.every((name) => hljs.getLanguage(name))) return;
		everyLanguage ??= Promise.all(
			Object.entries(files).map(([path, load]) => register(path.slice(LANGUAGE_DIR.length, -3), load)),
		);
		return everyLanguage;
	});
}

/**
 * Mermaid ships the diagram's colours as a `<style>` element inside the SVG, so
 * diagrams need a different filter from the document-level
 * `MARKDOWN_SANITIZE_CONFIG` (which forbids `<style>` outright). Keeping the two
 * policies distinct — and this one in one place — is what stops a document
 * author's `<style>` from being let through by the back door: this filter is
 * only ever applied to a string Mermaid produced, never to the document.
 *
 * `foreignObject` used to be on this allowlist as well, on the theory that
 * Mermaid needs it for labels. It never worked. The tag was allowed, but the
 * label lives in the *HTML* inside it, and DOMPurify removes every HTML child of
 * an SVG element whose tag is not an HTML integration point — `annotation-xml`
 * is the only one on its list, so `foreignObject`'s children are deleted no
 * matter what `ADD_TAGS` says. Allowing the tag could therefore only ever
 * produce an empty box. Worse, Mermaid's `<switch>`-based renderers (the user
 * journey, and anything configured with `textPlacement: 'fo'`) pair the
 * `foreignObject` with an SVG `<text>` fallback: an empty-but-present
 * `foreignObject` is what the browser picks, so keeping it *hid* a label that
 * had survived intact. `renderRichContent` now asks Mermaid for SVG-native
 * labels, and this filter no longer names the tag. See
 * scripts/preview.richContent.test.ts.
 *
 * On why that `<style>` is acceptable inside an exported file, see
 * `renderExportRichContent` in `export.ts`.
 */
export function sanitizeDiagramSvg(svg: string): string {
	return DOMPurify.sanitize(svg, {
		ADD_ATTR: ['dominant-baseline', 'text-anchor'],
	});
}

export interface RenderRichContentOptions {
	/**
	 * The elements holding processed Markdown. Live or detached, both work.
	 *
	 * A list, not one element, because the preview no longer rebuilds its
	 * article: `previewPatch.ts` replaces the blocks that changed and hands their
	 * new nodes here, so a keystroke typesets one paragraph instead of the
	 * document. The export passes the single detached element it is building.
	 * The roots must not contain one another — each is visited on its own, so a
	 * nested pair would be highlighted, typeset and wrapped twice.
	 */
	roots: HTMLElement[];
	/**
	 * Stand-ins for the real libraries, for tests. Omitted, each library is
	 * imported the first time the roots hold something it renders.
	 */
	libraries?: RichContentLibraries;
	/** Mermaid's own theme name, from `resolveMermaidTheme`. */
	mermaidTheme: string;
	/**
	 * Wires the header copy button. Omitted by the export: an exported file
	 * cannot run script at all (its policy grants no script privilege), so a
	 * handler there would be a button that does nothing.
	 */
	onCopyCode?: (code: string, label: HTMLElement) => void;
	/** Copy a diagram as an image. Omitted for an exported file, like `onCopyCode`. */
	onCopyDiagram?: (container: HTMLElement, button: HTMLElement) => void;
	/**
	 * Draws a line-number gutter in each code block. Only the preview asks:
	 * the exports build their article through this same function and must not
	 * carry numbers into a file or onto paper.
	 */
	lineNumbers?: boolean;
	/** Render code blocks collapsed by default with an expandable header bar. */
	collapseCodeBlocks?: boolean;
	/** 1-based renderer start lines of code blocks that should start expanded. */
	expandedCodeLines?: ReadonlySet<number>;
	/** Notifies the viewer whenever a code block is expanded or collapsed. */
	onCodeBlockToggle?: (startLine: number, expanded: boolean) => void;
	/** Injected so diagram ids are deterministic under test. */
	idFactory?: (index: number) => string;
	onError?: (error: unknown) => void;
}

function defaultIdFactory(index: number): string {
	return `mermaid-${Date.now()}-${index}-${Math.floor(Math.random() * 10000)}`;
}

/**
 * Enrichment replaces some blocks with a node of its own (a Mermaid diagram)
 * or moves them into one (a code block's shell). `previewPatch.ts` holds on to
 * the block it inserted and follows this to what stands in its place now.
 */
export const replacedBy = new WeakMap<Element, Element>();

export function carrySourcepos(from: Element, to: Element) {
	const sourcepos = from.getAttribute('data-sourcepos');
	if (sourcepos) to.setAttribute('data-sourcepos', sourcepos);
}

const COPY_ICON_SVG =
	'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';

const CODE_ICON_SVG =
	'<svg class="code-block-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>';

const CHEVRON_DOWN_SVG =
	'<svg class="code-block-chevron" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>';

const LANGUAGE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
	csharp: 'C#',
	cs: 'C#',
	'c#': 'C#',
	cpp: 'C++',
	'c++': 'C++',
	c: 'C',
	javascript: 'JavaScript',
	js: 'JavaScript',
	typescript: 'TypeScript',
	ts: 'TypeScript',
	tsx: 'TSX',
	jsx: 'JSX',
	python: 'Python',
	py: 'Python',
	rust: 'Rust',
	rs: 'Rust',
	go: 'Go',
	java: 'Java',
	kotlin: 'Kotlin',
	swift: 'Swift',
	html: 'HTML',
	css: 'CSS',
	scss: 'SCSS',
	json: 'JSON',
	yaml: 'YAML',
	yml: 'YAML',
	xml: 'XML',
	sql: 'SQL',
	bash: 'Bash',
	sh: 'Shell',
	shell: 'Shell',
	zsh: 'Zsh',
	powershell: 'PowerShell',
	ps1: 'PowerShell',
	markdown: 'Markdown',
	md: 'Markdown',
	svelte: 'Svelte',
	php: 'PHP',
	ruby: 'Ruby',
	rb: 'Ruby',
	dockerfile: 'Dockerfile',
};

function formatCodeLanguage(language: string): string {
	const trimmed = language.trim();
	if (!trimmed) return 'Code';
	return LANGUAGE_DISPLAY_NAMES[trimmed.toLowerCase()] ?? trimmed;
}

/**
 * Everything in `root`'s subtree matching `selector`, and `root` itself if it
 * matches.
 *
 * `querySelectorAll` alone was right while the root was the whole article,
 * because a block is never the article. It is wrong for a root that IS a block:
 * a patched-in `<p data-math="display">` would be skipped by its own typesetting
 * pass.
 */
function selfAndDescendants(root: HTMLElement, selector: string): Element[] {
	const matches: Element[] = root.matches(selector) ? [root] : [];
	matches.push(...root.querySelectorAll(selector));
	return matches;
}

/**
 * The numbers beside a code block, as one text node of `1\n2\n3…`.
 *
 * It is outside the `<code>`: the copy button reads the `<code>`'s text, so
 * the numbers can never reach the clipboard that way, and
 * `user-select: none` keeps them out of a hand-made selection. `aria-hidden`
 * keeps them out of a screen reader's reading of the code.
 */
function lineNumberGutter(doc: Document, code: string): HTMLElement {
	const lines = code.replace(/\n$/, '').split('\n').length;
	const gutter = doc.createElement('span');
	gutter.className = 'code-gutter';
	gutter.setAttribute('aria-hidden', 'true');
	gutter.setAttribute('contenteditable', 'false');
	gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n');
	return gutter;
}

/** A copy label's own content while it reads "Copied!". */
const copiedLabels = new WeakMap<HTMLElement, string>();

/**
 * Shows "Copied!" on a code block's label for 1.5 s.
 *
 * The content to restore is taken once per showing, so a second click inside
 * the 1.5 s does not take "Copied!" itself as the original.
 */
export function flashCopiedLabel(label: HTMLElement) {
	const original = copiedLabels.get(label) ?? label.innerHTML;
	copiedLabels.set(label, original);
	label.innerHTML = 'Copied!';
	label.classList.add('copied');
	setTimeout(() => {
		copiedLabels.delete(label);
		label.innerHTML = original;
		label.classList.remove('copied');
	}, 1500);
}

/**
 * The copy button in a diagram's top-right corner, styled and hidden in print
 * like a code block's (#1085). Added after every draw, since a redraw replaces
 * the container's contents.
 */
function addDiagramCopyButton(
	doc: Document,
	container: HTMLElement,
	onCopy: RenderRichContentOptions['onCopyDiagram'],
) {
	if (!onCopy) return;
	const button = doc.createElement('button');
	button.className = 'lang-label';
	button.title = 'Copy as image';
	button.innerHTML = COPY_ICON_SVG;
	button.onclick = (e) => {
		// Clicking a diagram opens it zoomed; the button is only a copy.
		e.stopPropagation();
		onCopy(container, button);
	};
	container.appendChild(button);
}

/** The tail of the chain `drawInTurn` appends to. */
let mermaidTurn: Promise<unknown> = Promise.resolve();

/**
 * Configures Mermaid and draws one diagram, as one turn no other pass can split.
 *
 * Mermaid's config is a single global. `initialize` writes it at once, while
 * `render` joins Mermaid's own queue and reads the config when its turn comes
 * (mermaid 11.16.1, `render2` → `mermaidAPI.render` → `getConfig()`). So a pass
 * that configured and then awaited a draw could have its next draw made in the
 * palette another pass configured meanwhile — a theme change over a pass still
 * drawing, or a PDF export over a preview render — and cached under its own
 * theme for the life of the window.
 *
 * The config itself lives in `mermaidPrint.ts`: `initialize` replaces the site
 * config rather than merging into it, so every draw sends the full set of keys.
 * See `mermaidConfig` for what `htmlLabels: false` is buying.
 */
function drawInTurn(
	mermaid: RichContentLibraries['mermaid'],
	theme: string,
	id: string,
	source: string,
): Promise<{ svg: string }> {
	const turn = mermaidTurn.then(() => {
		mermaid.initialize(mermaidConfig(theme));
		return mermaid.render(id, source);
	});
	mermaidTurn = turn.catch(() => {});
	return turn;
}

export async function renderRichContent(options: RenderRichContentOptions): Promise<void> {
	const { roots, libraries } = options;
	if (roots.length === 0) return;

	const doc = roots[0].ownerDocument ?? document;
	const idFactory = options.idFactory ?? defaultIdFactory;

	const codeBlocks = roots.flatMap((root) => selfAndDescendants(root, 'pre code'));
	const isDiagram = (block: Element) => block.classList.contains('language-mermaid');
	const languageOf = (block: Element) =>
		Array.from(block.classList).find((c) => c.startsWith('language-'))?.replace('language-', '') ?? '';

	const staleDiagrams = roots
		.flatMap((root) => selfAndDescendants(root, '.mermaid-diagram'))
		.filter(
			(container) =>
				readDiagramSource(container) !== null &&
				readDiagramTheme(container) !== options.mermaidTheme,
		);

	// Highlighting first: it is the lightest library and the most common need,
	// so code is coloured without waiting for KaTeX or Mermaid to load.
	const languages = new Set(codeBlocks.filter((block) => !isDiagram(block)).map(languageOf).filter(Boolean));
	let hljs = libraries ? libraries.hljs : highlighter.loaded;
	if (!libraries && languages.size > 0) {
		try {
			hljs ??= await highlighter.load();
			const pending = loadLanguages(hljs, languages);
			if (pending) await pending;
		} catch (error) {
			options.onError?.(error);
			console.error('Failed to load highlight.js:', error);
		}
	}
	for (const block of codeBlocks) {
		if (isDiagram(block)) continue;
		const codeEl = block as HTMLElement;
		const preEl = codeEl.parentElement as HTMLPreElement;
		const language = languageOf(codeEl);

		if (language && hljs?.getLanguage(language)) {
			try {
				const code = codeEl.textContent || '';
				codeEl.innerHTML = highlightedCode(language, code, () =>
					hljs.highlight(code, { language, ignoreIllegals: true }).value,
				);
				codeEl.classList.add('hljs');
			} catch (error) {
				options.onError?.(error);
				console.error('Failed to highlight code block:', error);
			}
		}

		if (preEl && preEl.tagName === 'PRE') {
			preEl.querySelectorAll('.lang-label').forEach((l) => l.remove());
			const codeContent = codeEl.textContent || '';

			if (options.collapseCodeBlocks) {
				const existingInner = preEl.parentElement?.classList.contains('code-block-inner')
					? (preEl.parentElement as HTMLDivElement)
					: null;
				const existingBody = existingInner?.parentElement?.classList.contains('code-block-body')
					? (existingInner.parentElement as HTMLDivElement)
					: null;
				const existingWrapper = existingBody?.parentElement?.classList.contains('code-block-shell')
					? (existingBody.parentElement as HTMLDivElement)
					: null;

				const wrapper = existingWrapper ?? doc.createElement('div');
				const body = existingBody ?? doc.createElement('div');
				const inner = existingInner ?? doc.createElement('div');

				if (!existingWrapper) {
					wrapper.className = 'code-block-shell';
					body.className = 'code-block-body';
					inner.className = 'code-block-inner';
					preEl.replaceWith(wrapper);
					inner.appendChild(preEl);
					body.appendChild(inner);
					wrapper.appendChild(body);
					replacedBy.set(preEl, wrapper);

					const startLine = codeBlockStartLine(preEl);
					const startExpanded = startLine !== null && options.expandedCodeLines?.has(startLine) === true;
					wrapper.classList.toggle('is-collapsed', !startExpanded);
				}

				for (const child of Array.from(wrapper.childNodes)) {
					if (
						child.nodeType === 1 &&
						((child as Element).classList.contains('code-block-header') ||
							(child as Element).classList.contains('lang-label'))
					) {
						(child as Element).remove();
					}
				}

				const header = doc.createElement('div');
				header.className = 'code-block-header is-collapsible';
				header.setAttribute('contenteditable', 'false');

				const title = doc.createElement('div');
				title.className = 'code-block-title';
				title.innerHTML = CODE_ICON_SVG;

				const langSpan = doc.createElement('span');
				langSpan.className = 'code-block-lang';
				langSpan.textContent = formatCodeLanguage(language);
				title.appendChild(langSpan);
				header.appendChild(title);

				const actions = doc.createElement('div');
				actions.className = 'code-block-actions';

				const onCopyCode = options.onCopyCode;
				if (onCopyCode) {
					const copyBtn = doc.createElement('button');
					copyBtn.type = 'button';
					copyBtn.className = 'code-block-copy lang-label';
					copyBtn.title = 'Click to copy code';
					copyBtn.setAttribute('aria-label', 'Copy code');
					copyBtn.innerHTML = COPY_ICON_SVG;
					copyBtn.onclick = (e) => {
						e.stopPropagation();
						onCopyCode(codeEl.textContent || '', copyBtn);
					};
					actions.appendChild(copyBtn);
				}

				const toggleBtn = doc.createElement('button');
				toggleBtn.type = 'button';
				toggleBtn.className = 'code-block-toggle';
				toggleBtn.innerHTML = CHEVRON_DOWN_SVG;

				const syncToggleState = () => {
					const collapsed = wrapper.classList.contains('is-collapsed');
					toggleBtn.setAttribute('aria-expanded', String(!collapsed));
					const actionLabel = collapsed ? 'Expand code block' : 'Collapse code block';
					toggleBtn.title = actionLabel;
					toggleBtn.setAttribute('aria-label', actionLabel);
				};

				const toggle = () => {
					const collapsed = wrapper.classList.toggle('is-collapsed');
					syncToggleState();
					invalidateAnchorMemos();
					const currentStartLine = codeBlockStartLine(preEl);
					if (currentStartLine !== null) options.onCodeBlockToggle?.(currentStartLine, !collapsed);
				};

				syncToggleState();
				toggleBtn.onclick = (e) => {
					e.stopPropagation();
					toggle();
				};
				header.onclick = (e) => {
					if ((e.target as Element | null)?.closest('.code-block-copy')) return;
					e.stopPropagation();
					toggle();
				};
				actions.appendChild(toggleBtn);
				header.appendChild(actions);
				wrapper.insertBefore(header, body);

				for (const child of Array.from(inner.childNodes)) {
					if (child.nodeType === 1 && (child as Element).classList.contains('code-gutter')) {
						(child as Element).remove();
					}
				}
				for (const child of Array.from(wrapper.childNodes)) {
					if (child.nodeType === 1 && (child as Element).classList.contains('code-gutter')) {
						(child as Element).remove();
					}
				}
				if (options.lineNumbers) {
					preEl.classList.add('has-code-gutter');
					inner.insertBefore(lineNumberGutter(doc, codeContent), preEl.nextSibling);
				} else {
					preEl.classList.remove('has-code-gutter');
				}
			} else {
				let wrapper = preEl.parentElement?.classList.contains('code-block-shell')
					? (preEl.parentElement as HTMLDivElement)
					: null;
				if (!wrapper) {
					wrapper = doc.createElement('div');
					wrapper.className = 'code-block-shell';
					preEl.replaceWith(wrapper);
					wrapper.appendChild(preEl);
					replacedBy.set(preEl, wrapper);
				}
				for (const child of Array.from(wrapper.childNodes)) {
					if (
						child.nodeType === 1 &&
						((child as Element).classList.contains('lang-label') ||
							(child as Element).classList.contains('code-gutter'))
					) {
						(child as Element).remove();
					}
				}
				const label = doc.createElement('button');
				label.className = 'lang-label';
				label.innerHTML = COPY_ICON_SVG;
				if (language) {
					const name = doc.createElement('span');
					name.className = 'lang-label-name';
					name.textContent = language;
					label.appendChild(name);
				}
				label.title = 'Click to copy code';
				const onCopyCode = options.onCopyCode;
				if (onCopyCode) {
					label.onclick = (e) => {
						e.stopPropagation();
						onCopyCode(codeContent, label);
					};
				}
				wrapper.appendChild(label);
				if (options.lineNumbers) {
					preEl.classList.add('has-code-gutter');
					wrapper.insertBefore(lineNumberGutter(doc, codeContent), preEl.nextSibling);
				} else {
					preEl.classList.remove('has-code-gutter');
				}
			}
		}
	}

	// KaTeX only when there is math: a `data-math` block, or the `\(`/`\[`
	// delimiters `processMarkdownHtml` mints (MATH_DELIMITERS).
	const mathElements = roots.flatMap((root) => selfAndDescendants(root, '[data-math]'));
	const hasDelimiters = roots.some((root) => /\\[([]/.test(root.textContent ?? ''));
	let math = libraries ?? mathLibraries.loaded;
	if (!libraries && !math && (mathElements.length > 0 || hasDelimiters)) {
		try {
			math = await mathLibraries.load();
		} catch (error) {
			options.onError?.(error);
			console.error('Failed to load KaTeX:', error);
		}
	}
	const katex = math?.katex;
	const renderMathInElement = math?.renderMathInElement;

	if (katex) {
		for (const el of mathElements) {
			const isDisplay = el.getAttribute('data-math') === 'display';
			const mathSource = el.getAttribute('data-math-source') || el.textContent || '';
			try {
				el.innerHTML = renderedMath(mathSource, isDisplay, () =>
					katex.renderToString(mathSource, {
						displayMode: isDisplay,
						throwOnError: false,
					}),
				);
				if (options.collapseCodeBlocks) el.setAttribute('contenteditable', 'false');
			} catch (e) {
				options.onError?.(e);
				console.error('KaTeX rendering error:', e);
			}
		}
	}

	if (renderMathInElement && hasDelimiters) {
		for (const root of roots) {
			renderMathInElement(root, {
				delimiters: MATH_DELIMITERS,
				throwOnError: false,
			});
			if (options.collapseCodeBlocks) {
				for (const formula of selfAndDescendants(root, '.katex')) {
					formula.setAttribute('contenteditable', 'false');
				}
			}
		}
	}

	const diagramBlocks = codeBlocks.filter(isDiagram);
	if (diagramBlocks.length === 0 && staleDiagrams.length === 0) return;
	let mermaid = libraries ? libraries.mermaid : diagrams.loaded;
	try {
		mermaid ??= await diagrams.load();
	} catch (error) {
		options.onError?.(error);
		console.error('Failed to load Mermaid:', error);
		return;
	}
	let diagramIndex = 0;

	const drawDiagram = async (source: string, svgId: string): Promise<string> => {
		const cached = lookupDiagramTemplate(source, options.mermaidTheme);
		if (cached !== null) return fillDiagramTemplate(cached, svgId);
		const { svg } = await drawInTurn(mermaid, options.mermaidTheme, svgId, source);
		if (!source.includes(svgId)) {
			const template = templateDiagramSvg(svg, svgId);
			if (template !== null) storeDiagramTemplate(source, options.mermaidTheme, template);
		}
		return svg;
	};

	for (const container of staleDiagrams) {
		const source = readDiagramSource(container) as string;
		try {
			container.innerHTML = sanitizeDiagramSvg(await drawDiagram(source, idFactory(diagramIndex++)));
			if (options.collapseCodeBlocks) container.setAttribute('contenteditable', 'false');
			addDiagramCopyButton(doc, container as HTMLElement, options.onCopyDiagram);
			rememberDiagramSource(container, source, options.mermaidTheme);
		} catch (error) {
			options.onError?.(error);
			console.error('Failed to re-render Mermaid diagram for the new theme:', error);
		}
	}
	for (const block of diagramBlocks) {
		const codeEl = block as HTMLElement;
		const preEl = codeEl.parentElement as HTMLPreElement;
		const mermaidCode = codeEl.textContent || '';
		try {
			const svg = await drawDiagram(mermaidCode, idFactory(diagramIndex++));

			const container = doc.createElement('div');
			container.className = 'mermaid-diagram';
			carrySourcepos(preEl, container);
			rememberDiagramSource(container, mermaidCode, options.mermaidTheme);
			if (options.collapseCodeBlocks) container.setAttribute('contenteditable', 'false');
			container.innerHTML = sanitizeDiagramSvg(svg);
			addDiagramCopyButton(doc, container, options.onCopyDiagram);
			preEl.replaceWith(container);
			replacedBy.set(preEl, container);
		} catch (error) {
			options.onError?.(error);
			console.error('Failed to render Mermaid diagram:', error);
			const errorDiv = doc.createElement('div');
			errorDiv.className = 'mermaid-error';
			if (options.collapseCodeBlocks) errorDiv.setAttribute('contenteditable', 'false');
			carrySourcepos(preEl, errorDiv);
			errorDiv.style.color = 'red';
			errorDiv.style.padding = '1em';
			errorDiv.textContent = `Error rendering Mermaid diagram: ${error}`;
			preEl.replaceWith(errorDiv);
			replacedBy.set(preEl, errorDiv);
		}
		invalidateAnchorMemos();
	}
}