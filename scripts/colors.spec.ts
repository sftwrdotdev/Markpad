import assert from 'node:assert/strict';
import { flushSync } from 'svelte';
import { afterEach, describe, onTestFinished, test, vi } from 'vitest';

import { COLOR_VARS, followColors, type ColorSettings } from '../src/lib/utils/colorsEffect.svelte.js';
import { THEME_COLOR_SLOTS, normalizeThemeColorOverrides, themeColorKey, withThemeColor } from '../src/lib/utils/themeColorSlots.js';
import { patchHost } from '../src/lib/utils/previewPatch.js';
import { renderRichContent } from '../src/lib/utils/richContent.js';
import { clearVscodeTheme, parseAndApplyVscodeTheme } from '../src/lib/utils/theme.js';
import { runeEffect } from './runeEffect.svelte.js';
import { runeProps } from './runeProps.svelte.js';
import { readSource } from './sourceTree.js';

// The theme import defines a Monaco theme; only its two calls matter here.
vi.mock('monaco-editor', () => ({ editor: { setTheme: vi.fn(), defineTheme: vi.fn() } }));

const rootStyle = () => document.documentElement.style;

afterEach(() => {
	clearVscodeTheme();
	for (const name of COLOR_VARS) rootStyle().removeProperty(name);
});

describe('imported VS Code theme', () => {
	async function importedRootRule(colors: Record<string, string>): Promise<string> {
		await parseAndApplyVscodeTheme(JSON.stringify({ type: 'dark', colors }), 'Test');
		return document.getElementById('vscode-theme-style')!.textContent!;
	}

	// #1055, #1128: the preview's selection, blockquote and line-number colours
	// come from the theme the way its other colours do.
	test('maps the selection, blockquote and line number keys to the preview variables', async () => {
		const rule = await importedRootRule({
			'editor.selectionBackground': '#ff000055',
			'textBlockQuote.background': '#00ff0022',
			'textBlockQuote.border': 'rgb(1, 2, 3)',
			'editorLineNumber.foreground': '#123456',
		});
		assert.match(rule, /--md-selection: #ff000055;/);
		assert.match(rule, /--md-quote-bg: #00ff0022;/);
		assert.match(rule, /--md-quote-border: rgb\(1, 2, 3\);/);
		assert.match(rule, /--md-code-line-number: #123456;/);
	});

	test('leaves the variables out when the theme does not set them, so the stylesheet default applies', async () => {
		const rule = await importedRootRule({ 'editor.background': '#101010' });
		for (const name of ['--md-selection', '--md-quote-bg', '--md-quote-border', '--md-code-line-number']) {
			assert.ok(!rule.includes(name), `${name} must not be defined`);
		}
	});

	test('drops a value that is not a plain colour', async () => {
		const rule = await importedRootRule({ 'textBlockQuote.background': 'red; } body { display: none' });
		assert.ok(!rule.includes('--md-quote-bg'));
	});
});

describe('colour settings effect', () => {
	function harness(initial: Partial<ColorSettings> = {}) {
		const state = runeProps<ColorSettings>({
			overrides: {},
			coloredHeadings: false,
			headings: ['#E36C0A', '#D99A00', '#9AA11A', '#6FB07A', '#4FA3A5', '#C16A92'],
			...initial,
		});
		const dispose = runeEffect(() => followColors(() => state));
		onTestFinished(dispose);
		flushSync();
		return state;
	}

	test('writes a changed colour onto the root and removes it again when it is cleared', () => {
		const state = harness();
		assert.equal(rootStyle().getPropertyValue('--md-selection'), '');

		state.overrides = { '--md-selection': '#336699', '--md-quote-bg': '#eeeeee', '--color-canvas-default': '#101820' };
		flushSync();
		assert.equal(rootStyle().getPropertyValue('--md-selection'), '#336699');
		assert.equal(rootStyle().getPropertyValue('--md-quote-bg'), '#eeeeee');
		assert.equal(rootStyle().getPropertyValue('--color-canvas-default'), '#101820');

		state.overrides = { '--md-quote-bg': '#eeeeee' };
		flushSync();
		assert.equal(rootStyle().getPropertyValue('--md-selection'), '');
		assert.equal(rootStyle().getPropertyValue('--color-canvas-default'), '');
		assert.equal(rootStyle().getPropertyValue('--md-quote-bg'), '#eeeeee');
	});

	test('does not write a value that is not a plain colour, or a variable the page does not list', () => {
		harness({ overrides: { '--md-selection': 'red; } body { display: none', '--md-quote-border': 'url(https://example.com/x)', '--color-whitespace': '#ff0000' } });
		assert.equal(rootStyle().getPropertyValue('--md-selection'), '');
		assert.equal(rootStyle().getPropertyValue('--md-quote-border'), '');
		assert.equal(rootStyle().getPropertyValue('--color-whitespace'), '');
	});

	// #171: with the toggle off the headings keep the theme's colour.
	test('writes the heading colours only while Colored headings is on', () => {
		const state = harness();
		for (let level = 1; level <= 6; level++) assert.equal(rootStyle().getPropertyValue(`--md-h${level}`), '');

		state.coloredHeadings = true;
		flushSync();
		assert.equal(rootStyle().getPropertyValue('--md-h1'), '#E36C0A');
		assert.equal(rootStyle().getPropertyValue('--md-h6'), '#C16A92');

		state.headings = ['#111111', '', '#333333', '#444444', '#555555', '#666666'];
		flushSync();
		assert.equal(rootStyle().getPropertyValue('--md-h1'), '#111111');
		assert.equal(rootStyle().getPropertyValue('--md-h2'), '', 'an empty heading colour follows the theme');

		state.coloredHeadings = false;
		flushSync();
		for (let level = 1; level <= 6; level++) assert.equal(rootStyle().getPropertyValue(`--md-h${level}`), '');
	});

	test('a changed colour outranks the imported theme', async () => {
		// The theme's own rule is a stylesheet rule on `:root[data-theme="vscode"]`;
		// the change is an inline declaration on the same element.
		await parseAndApplyVscodeTheme(JSON.stringify({ type: 'dark', colors: { 'editor.selectionBackground': '#ff000055' } }), 'Test');
		harness({ overrides: { '--md-selection': '#00ff00' } });
		assert.equal(rootStyle().getPropertyValue('--md-selection'), '#00ff00');
	});
});

describe('the theme colours the page lists', () => {
	test('each is a variable the imported theme writes, and something in the app draws with it', async () => {
		const rule = await (async () => {
			await parseAndApplyVscodeTheme(JSON.stringify({ type: 'dark', colors: {}, tokenColors: [{ scope: ['markup.heading', 'markup.bold', 'markup.italic', 'markup.inline.raw', 'markup.underline.link', 'markup.strikethrough', 'markup.quote'], settings: { foreground: '#123456' } }] }), 'Test');
			return document.getElementById('vscode-theme-style')!.textContent!;
		})();
		const components = import.meta.glob('../src/**/*.svelte', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
		const drawn = [readSource('src/styles.css'), ...Object.values(components)].join('\n');
		for (const slot of THEME_COLOR_SLOTS) {
			const optional = ['--md-selection', '--md-quote-bg', '--md-quote-border', '--md-code-line-number'].includes(slot.cssVar);
			if (!optional) assert.ok(rule.includes(`${slot.cssVar}:`), `${slot.cssVar} is written by the theme import`);
			assert.ok(drawn.includes(`var(${slot.cssVar}`), `${slot.cssVar} is drawn with`);
		}
	});

	test('changes are kept per theme, and the desktop appearance picks the system theme', () => {
		assert.equal(themeColorKey('system', true), 'dark');
		assert.equal(themeColorKey('system', false), 'light');
		assert.equal(themeColorKey('vscode:Nord', true), 'vscode:Nord');

		let overrides = withThemeColor({}, 'dark', '--color-fg-default', '#eeeeee');
		overrides = withThemeColor(overrides, 'vscode:Nord', '--md-link', '#88c0d0');
		assert.deepEqual(overrides, { dark: { '--color-fg-default': '#eeeeee' }, 'vscode:Nord': { '--md-link': '#88c0d0' } });
		overrides = withThemeColor(overrides, 'dark', '--color-fg-default', '');
		assert.deepEqual(overrides, { 'vscode:Nord': { '--md-link': '#88c0d0' } }, 'a theme with no changes left is dropped');
	});

	test('stored changes keep only known variables with plain colours', () => {
		assert.deepEqual(
			normalizeThemeColorOverrides({
				dark: { '--color-fg-default': ' #eeeeee ', '--color-whitespace': '#ff0000', '--md-link': 'red; }' },
				light: 'nope',
				'vscode:A': { '--md-link': 42 },
			}),
			{ dark: { '--color-fg-default': '#eeeeee' } },
		);
		assert.deepEqual(normalizeThemeColorOverrides(null), {});
		assert.deepEqual(normalizeThemeColorOverrides([]), {});
	});
});

describe('stylesheet', () => {
	/** The app's real stylesheet, parsed by the DOM into rules. */
	function rules(): CSSStyleRule[] {
		const style = document.createElement('style');
		style.textContent = readSource('src/styles.css');
		document.head.appendChild(style);
		onTestFinished(() => style.remove());
		return [...style.sheet!.cssRules].filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule);
	}
	const declared = (selector: string, property: string) =>
		rules()
			.filter((rule) => rule.selectorText === selector)
			.map((rule) => rule.style.getPropertyValue(property))
			.join(' ');

	// #171: a PDF of the document is shared with others and keeps the theme's colour.
	test('printing drops the coloured headings', () => {
		const style = document.createElement('style');
		style.textContent = readSource('src/styles.css');
		document.head.appendChild(style);
		onTestFinished(() => style.remove());
		const print = [...style.sheet!.cssRules].find((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.media.mediaText === 'print')!;
		const headings = [...print.cssRules].filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && /h[1-6]/.test(rule.selectorText) && rule.style.getPropertyValue('color') !== '');
		assert.ok(headings.length > 0);
		for (const rule of headings) assert.doesNotMatch(rule.style.getPropertyValue('color'), /--md-h\d/);
		assert.ok(headings.some((rule) => rule.selectorText.includes('h1')));
	});

	// #1055: it was a fixed blue that looked wrong on warm themes.
	test('the preview selection colour is the variable, with the old blue as its default', () => {
		const value = declared('::selection', 'background-color');
		assert.match(value, /var\(--md-selection, rgba\(78, 179, 226, 0.2\)\)/);
	});

	test('the blockquote background and border read their variables and default to the old look', () => {
		assert.match(declared('.markdown-body blockquote', 'background-color'), /var\(--md-quote-bg, transparent\)/);
		assert.match(declared('.markdown-body blockquote', 'border-left'), /var\(--md-quote-border, var\(--color-border-default\)\)/);
	});

	test('each heading level reads its own colour variable before the theme heading colour', () => {
		for (let level = 1; level <= 6; level++) {
			assert.match(declared(`.markdown-body h${level}`, 'color'), new RegExp(`var\\(--md-h${level}, var\\(--md-heading`));
		}
	});
});

describe('code block line numbers', () => {
	const libraries = {
		hljs: { getLanguage: () => null },
		katex: null,
		renderMathInElement: null,
		mermaid: { initialize() {}, render: async () => ({ svg: '<svg></svg>' }) },
	};
	const CODE = 'const a = 1;\nconst b = 2;\nconst c = 3;\n';

	function article(): HTMLElement {
		const root = document.createElement('div');
		root.innerHTML = `<pre><code class="language-js">${CODE}</code></pre><pre><code>one\ntwo</code></pre>`;
		document.body.replaceChildren(root);
		return root;
	}
	const enrich = (root: HTMLElement, lineNumbers: boolean, onCopyCode?: (code: string) => void) =>
		renderRichContent({ roots: [root], libraries: libraries as never, mermaidTheme: 'default', lineNumbers, onCopyCode });
	const gutters = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('.code-gutter')];

	test('adds a hidden, unselectable gutter that numbers the lines without the trailing newline', async () => {
		const root = article();
		await enrich(root, true);
		const [first, second] = gutters(root);
		assert.equal(first.textContent, '1\n2\n3');
		assert.equal(second.textContent, '1\n2');
		assert.equal(first.getAttribute('aria-hidden'), 'true');
		assert.ok(first.parentElement!.querySelector(':scope > pre')!.classList.contains('has-code-gutter'));
		// Outside the <pre>, which scrolls sideways, so the numbers stay put.
		assert.equal(first.closest('pre'), null);
	});

	test('the copy button and the code text carry no numbers', async () => {
		const root = article();
		const copied: string[] = [];
		await enrich(root, true, (code) => void copied.push(code));
		root.querySelector<HTMLElement>('.lang-label')!.click();
		assert.deepEqual(copied, [CODE]);
		assert.equal(root.querySelector('code')!.textContent, CODE);
	});

	test('enriching the same blocks again does not add a second gutter', async () => {
		const root = article();
		await enrich(root, true);
		await enrich(root, true);
		assert.equal(gutters(root).length, 2);
		assert.equal(root.querySelectorAll('.lang-label').length, 2);
	});

	test('a gutter survives the block patch exactly once per block', async () => {
		const host = document.createElement('div');
		document.body.replaceChildren(host);
		const block = (text: string, line: number) => `<pre data-sourcepos="${line}:1-${line + 2}:3"><code>${text}</code></pre>`;
		const tab = () => ({ filePath: '/a.md', foldOverrides: new Set<string>() });
		const html = (tail: string) => [block('a\nb', 1), block(tail, 5)].join('\0\n');

		let patch = patchHost(host, html('x'), tab, () => {});
		await renderRichContent({ roots: patch.inserted, libraries: libraries as never, mermaidTheme: 'default', lineNumbers: true });
		assert.equal(gutters(host).length, 2);

		// Only the second block changed; the first keeps its gutter and gets no second one.
		patch = patchHost(host, html('x\ny\nz'), tab, () => {});
		await renderRichContent({ roots: patch.inserted, libraries: libraries as never, mermaidTheme: 'default', lineNumbers: true });
		const all = gutters(host);
		assert.equal(all.length, 2);
		assert.deepEqual(all.map((g) => g.textContent), ['1\n2', '1\n2\n3']);
	});

	test('with the toggle off no gutter is drawn, and turning it off removes the ones that were', async () => {
		const root = article();
		await enrich(root, false);
		assert.equal(gutters(root).length, 0);
		assert.equal(root.querySelectorAll('.has-code-gutter').length, 0);

		await enrich(root, true);
		assert.equal(gutters(root).length, 2);
		await enrich(root, false);
		assert.equal(gutters(root).length, 0);
		assert.equal(root.querySelectorAll('.has-code-gutter').length, 0);
	});

	test('an enrichment that does not ask for numbers, like the exports, draws none', async () => {
		const root = article();
		await renderRichContent({ roots: [root], libraries: libraries as never, mermaidTheme: 'default' });
		assert.equal(gutters(root).length, 0);
	});
});

describe('a colour that follows the theme', () => {
	test('a computed colour reads back as hex, with alpha only when it is not opaque', async () => {
		const { cssColorToHex } = await import('../src/lib/utils/themeColorProbe.js');
		assert.equal(cssColorToHex('rgb(1, 2, 255)'), '#0102ff');
		assert.equal(cssColorToHex('rgba(78, 179, 226, 0.2)'), '#4eb3e233');
		assert.equal(cssColorToHex('rgba(0, 0, 0, 0)'), '#00000000');
		assert.equal(cssColorToHex('rgb(10 20 30 / 50%)'), '#0a141e80');
		assert.equal(cssColorToHex('color(srgb 1 0 0)'), '#ff0000');
		assert.equal(cssColorToHex('var(--x)'), null);
	});

	test('the probe resolves an expression the way the preview would', async () => {
		const { resolveCssColor } = await import('../src/lib/utils/themeColorProbe.js');
		assert.equal(resolveCssColor('rgb(1, 2, 3)'), '#010203');
		assert.equal(document.querySelectorAll('.markdown-body[aria-hidden]').length, 0, 'the probe is removed');
	});

	test('a typed hex colour is accepted with or without #, and anything else is not', async () => {
		const { parseHexInput, pickerHex } = await import('../src/lib/utils/themeColorProbe.js');
		assert.equal(parseHexInput(' ABC '), '#abc');
		assert.equal(parseHexInput('#11223344'), '#11223344');
		assert.equal(parseHexInput(''), '');
		assert.equal(parseHexInput('#12345'), null);
		assert.equal(parseHexInput('red'), null);
		assert.equal(pickerHex('#abc'), '#aabbcc');
		assert.equal(pickerHex('#11223344'), '#112233');
		assert.equal(pickerHex(''), '#888888');
	});
});

describe('Theme settings page', async () => {
	const { mount, unmount, tick } = await import('svelte');
	const { default: Settings } = await import('../src/lib/components/Settings.svelte');
	const { settings } = await import('../src/lib/stores/settings.svelte.js');

	test('is a category after Appearance, its rows are searchable, and a colour can be set and cleared', async () => {
		const previousBridge = (window as any).__TAURI_INTERNALS__;
		const previousScroll = Element.prototype.scrollIntoView;
		Element.prototype.scrollIntoView = function () {};
		(window as any).__TAURI_INTERNALS__ = {
			invoke: async (cmd: string) => cmd === 'get_system_fonts' || cmd === 'get_saved_vscode_themes' ? [] : cmd === 'plugin:app|version' ? '1.0' : 'macos',
			transformCallback: () => 0,
		};
		const previousLanguage = settings.language;
		settings.setLanguage('en');
		const target = document.body.appendChild(document.createElement('div'));
		const app = mount(Settings, { target, props: { show: true, onclose() {} }, intro: false });
		onTestFinished(() => {
			unmount(app);
			target.remove();
			settings.resetColors(themeColorKey(settings.theme, false));
			settings.setLanguage(previousLanguage);
			Element.prototype.scrollIntoView = previousScroll;
			(window as any).__TAURI_INTERNALS__ = previousBridge;
		});
		flushSync();
		await new Promise((resolve) => setTimeout(resolve, 60));

		const nav = [...target.querySelectorAll<HTMLButtonElement>('.nav-item')].map((button) => button.textContent!.trim());
		assert.equal(nav[nav.indexOf('Appearance') + 1], 'Theme');
		// The theme picker and the VS Code import open the Theme page, ahead of the colours.
		[...target.querySelectorAll<HTMLButtonElement>('.nav-item')].find((button) => button.textContent!.trim() === 'Theme')!.click();
		flushSync();
		const rows = [...target.querySelectorAll<HTMLElement>('.settings-panel [data-search-target]')].map((row) => row.dataset.searchTarget);
		assert.deepEqual(rows.slice(0, 3), ['appearance-theme', 'theme-import', 'theme-group-window']);
		// Every colour the theme sets has a row.
		for (const slot of THEME_COLOR_SLOTS) assert.ok(target.querySelector(`#theme-color${slot.cssVar.slice(1)}`), slot.cssVar);
		assert.ok(target.querySelector('h3.settings-subheading'));

		const search = target.querySelector<HTMLInputElement>('input[aria-label="Search settings"]')!;
		search.value = 'blockquote background';
		search.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		const result = [...target.querySelectorAll<HTMLButtonElement>('.search-result')].find((button) => button.textContent?.includes('Blockquote background'));
		assert.ok(result, 'the row is found by search');
		result.click();
		await tick();
		flushSync();

		const theme = themeColorKey(settings.theme, false);
		const changed = () => settings.themeColorOverrides[theme]?.['--md-quote-bg'];
		const picker = target.querySelector<HTMLInputElement>('#theme-color-md-quote-bg')!;
		const control = picker.closest<HTMLElement>('.color-control')!;
		const resetButton = control.querySelector<HTMLButtonElement>('button.color-reset')!;
		assert.equal(resetButton.classList.contains('hidden'), true, 'no reset while it follows the theme');
		picker.value = '#112233';
		picker.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		assert.equal(changed(), '#112233');
		assert.equal(resetButton.classList.contains('hidden'), false);
		assert.equal(resetButton.title, 'Follow theme');
		resetButton.click();
		flushSync();
		assert.equal(changed(), undefined);

		// The hex field beside the picker takes a typed colour, with or without `#`.
		const hex = control.querySelector<HTMLInputElement>('input.color-hex')!;
		const typeHex = (text: string) => {
			hex.value = text;
			hex.dispatchEvent(new Event('change', { bubbles: true }));
			flushSync();
		};
		typeHex('3A4b5C');
		assert.equal(changed(), '#3a4b5c');
		assert.equal(picker.value, '#3a4b5c');
		assert.equal(hex.classList.contains('following'), false);
		// Not a colour: the field goes back to what it showed, and nothing is saved.
		typeHex('#12345');
		assert.equal(changed(), '#3a4b5c');
		assert.equal(hex.value, '#3a4b5c');
		// Emptied: the colour follows the theme again.
		typeHex('');
		assert.equal(changed(), undefined);
		assert.equal(hex.classList.contains('following'), true);

		// A change belongs to the theme it was made in.
		typeHex('#445566');
		settings.setThemeColor('vscode:Other', '--md-link', '#010101');
		settings.coloredHeadings = true;
		settings.headingColor3 = '#abcdef';
		const reset = [...target.querySelectorAll<HTMLButtonElement>('.reset-text-btn')].find((button) => button.textContent?.trim() === 'Reset colors')!;
		flushSync();
		reset.click();
		flushSync();
		assert.equal(settings.coloredHeadings, false);
		assert.equal(settings.headingColor3, '#9AA11A');
		assert.equal(changed(), undefined);
		assert.equal(settings.themeColorOverrides['vscode:Other']?.['--md-link'], '#010101', 'other themes keep their changes');
		settings.setThemeColor('vscode:Other', '--md-link', '');
	});
});
