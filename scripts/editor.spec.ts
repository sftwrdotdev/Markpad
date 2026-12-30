import assert from 'node:assert/strict';
import { flushSync } from 'svelte';
import { afterAll, describe, test, vi } from 'vitest';

import { parseTableAt } from '../src/lib/utils/tableEditing.js';
import { clipboardTable, createTablePaste } from '../src/lib/utils/pasteTable.js';
import { editorActions, type EditorActionDeps } from '../src/lib/utils/editorActions.js';
import { countWords, documentCounts, previewShowsCount, type DocumentCounts } from '../src/lib/utils/wordCount.js';
import { followPreviewCounts, PREVIEW_COUNT_DELAY_MS } from '../src/lib/utils/previewCountEffect.svelte.js';
import { runeEffect } from './runeEffect.svelte.js';
import { runeProps } from './runeProps.svelte.js';
import { isAltGraphChord } from '../src/lib/utils/viewerKeymap.js';
import { contextMenuFor, editorContextMenuItems, type EditorMenuPane } from '../src/lib/utils/viewerContextMenu.js';
import { type LanguageCode, loadLocale, t } from '../src/lib/utils/i18n.js';
import { translations } from './allTranslations.js';

/*
 * The status bar counted `text.match(/\S+/g)` and then kept only the tokens
 * matching `\w` — `[A-Za-z0-9_]`. Both halves are Latin-only assumptions, and
 * together they made a Chinese or Japanese paragraph worth nothing: one token,
 * no `\w` in it, dropped. A document with no Latin characters read "0 字".
 *
 * The reported case is milder only by accident — the sentence happened to
 * contain "18", so the whole line survived the filter as a single word.
 */
describe('word count', () => {
	test('a CJK paragraph is counted per character, not as one token', () => {
		// github.com/sftwrdotdev/Markpad/issues/691, verbatim. 18 Han characters
		// plus 12 space-separated words; the app used to say 12.
		const document =
			'尊敬的开发者您好，这里应该有18个中文字符。\n' +
			'Dear developers, there are 18 Chinese characters in the above text.';
		assert.equal(countWords(document), 30);
	});

	test('a document with no Latin characters is not zero', () => {
		// The failure the issue did not reach, and the one that matters more.
		assert.equal(countWords('中文文档没有任何拉丁字母'), 12);
		assert.equal(countWords('日本語のテキストです'), 10);
	});

	test('CJK punctuation is not a word', () => {
		// `，` and `。` are Script=Common, so they reach the whitespace pass and
		// have to be filtered there, exactly like `.` and `,`.
		assert.equal(countWords('你好，世界。'), 4);
		assert.equal(countWords('Hello, world.'), 2);
	});

	test('a number wedged between CJK characters stays its own word', () => {
		// Removing the CJK run instead of spacing it would glue `18` to `年`'s
		// neighbours across the gap.
		assert.equal(countWords('第1章和第2章'), 7);
	});

	test('a script with no ASCII in it is not zero either', () => {
		// The `\w` filter was `[A-Za-z0-9_]`, so it dropped these tokens whole.
		// Korean is spaced, so the whitespace pass is the right unit for it — three
		// words, not eight syllables.
		assert.equal(countWords('안녕하세요 반갑습니다 여러분'), 3);
		assert.equal(countWords('Привет мир'), 2);
		assert.equal(countWords('Γειά σου κόσμε'), 3);
	});

	test('Latin counting is unchanged', () => {
		assert.equal(countWords(''), 0);
		assert.equal(countWords('   \n\t  '), 0);
		assert.equal(countWords('Hello world'), 2);
		assert.equal(countWords('one\ntwo\tthree'), 3);
		// Punctuation-only tokens were already excluded and still are. `___` is a
		// horizontal rule and now goes with them: it used to count as a word only
		// because `_` is in `\w`.
		assert.equal(countWords('--- *** ### ___'), 0);
	});
});

// #954: the count lived only in the editor's status bar, so reading mode had
// none. The preview has its own setting for it.
describe('word count in the preview', () => {
	const on = { previewWordCount: true, zenMode: false };

	test('the preview shows the count whenever it is on screen and its setting is on', () => {
		// Reading mode and split view alike: the setting is the preview's own.
		assert.equal(previewShowsCount(on, true), true);
		assert.equal(previewShowsCount({ ...on, previewWordCount: false }, true), false);
	});

	test('no preview on screen, or zen mode, means no preview count', () => {
		assert.equal(previewShowsCount(on, false), false);
		assert.equal(previewShowsCount({ ...on, zenMode: true }, true), false);
	});

	test('the preview counts the markdown source, as the editor does', () => {
		const source = '# Title\n\n**Bold** 中文 [link](https://example.com)\r\n';
		// Title, Bold, 中, 文, and the link as one token. Characters are UTF-16
		// units including the CRLF, the unit Monaco's `getValueLength` reports.
		assert.deepEqual(documentCounts(source), { words: 5, characters: source.length });
		assert.equal(documentCounts(source).words, countWords(source));
	});
});

// #954 review: in split view the source changes on every keystroke, and a
// count is ~400 ms on a 1 MB document, so it waits for a pause in typing.
describe('the preview count waits for a pause in typing', () => {
	function follow() {
		const state = runeProps({ source: 'one two', document: 'a' as string | null, shown: true });
		let counts: { readonly current: DocumentCounts | null } = { current: null };
		const dispose = runeEffect(() => {
			counts = followPreviewCounts(() => state.source, () => state.document, () => state.shown);
		});
		flushSync();
		return { state, counts: () => counts.current, dispose };
	}

	test('an edit is counted after the pause, a new document or showing the bar at once', () => {
		vi.useFakeTimers();
		try {
			const run = follow();
			assert.deepEqual(run.counts(), { words: 2, characters: 7 }, 'counted as soon as it is shown');

			run.state.source = 'one two three';
			flushSync();
			assert.equal(run.counts()?.words, 2, 'a keystroke does not count at once');
			vi.advanceTimersByTime(PREVIEW_COUNT_DELAY_MS);
			assert.equal(run.counts()?.words, 3);

			run.state.document = 'b';
			run.state.source = 'x';
			flushSync();
			assert.equal(run.counts()?.words, 1, 'another document is never shown with the old count');

			run.state.shown = false;
			flushSync();
			assert.equal(run.counts(), null);
			run.dispose();
		} finally {
			vi.useRealTimers();
		}
	});
});

// loadMonaco patches jsdom globals for Monaco; put them back once this file is done.
const realGetContext = HTMLCanvasElement.prototype.getContext;
const realMatchMedia = window.matchMedia;
afterAll(() => {
	HTMLCanvasElement.prototype.getContext = realGetContext;
	window.matchMedia = realMatchMedia;
	delete (navigator as unknown as Record<string, unknown>).userAgent;
	delete (document as unknown as Record<string, unknown>).queryCommandSupported;
});

async function loadMonaco() {
	// The web branch, on Windows, as `editor.chords.spec.ts` explains.
	(document as unknown as { queryCommandSupported: () => boolean }).queryCommandSupported = () => true;
	Object.defineProperty(navigator, 'userAgent', {
		value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
		configurable: true,
	});
	// Monaco measures the pixel ratio and fonts through a 2D context jsdom does
	// not have. Nothing here renders, so any answer will do.
	const ctx: unknown = new Proxy(
		{},
		{
			get: (_target, name) =>
				name === 'measureText' ? () => ({ width: 7 }) : String(name).endsWith('PixelRatio') ? 1 : () => ctx,
		},
	);
	(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ctx;
	window.matchMedia ??= () =>
		({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;

	const realPlatform = process.platform;
	const realVersions = process.versions;
	Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
	Object.defineProperty(process, 'versions', { value: { ...realVersions, node: undefined }, configurable: true });
	try {
		return await import('monaco-editor');
	} finally {
		Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
		Object.defineProperty(process, 'versions', { value: realVersions, configurable: true });
	}
}

// #1162
describe('Paste as Markdown Table', () => {
	test('reads quoted spreadsheet cells and preserves empty columns', () => {
		assert.equal(clipboardTable('', 'A\tB\tC\r\n"x""y"\t"a\nb"\t\r\n'), [
			'| A   | B      | C   |',
			'| --- | ------ | --- |',
			'| x"y | a<br>b |     |',
		].join('\n'));
	});

	test('takes only text from HTML, ahead of the plain text representation', () => {
		const html = '<table><tr><th>A</th><th>B</th></tr>' +
			'<tr><td><b>a|b</b><br>\nc</td><td><script>bad</script><img src="bad">&lt;x&gt;![i](url)</td></tr></table>';
		const result = clipboardTable(html, 'a\tb')!;
		assert.ok(result.includes('a\\|b<br>c'));
		assert.ok(result.includes('\\<x\\>!\\[i\\](url)'));
		assert.ok(!result.includes('bad'));
		assert.ok(clipboardTable('', '==x==\t++y++')!.includes('\\=\\=x\\=\\= | \\+\\+y\\+\\+'));
	});

	test('rejects malformed, merged or excessively padded tables', () => {
		for (const text of ['plain', 'a\tb\nx', 'a\tb\n"bad\ty', 'a'.repeat(10_000) + '\tb\nc\td'.repeat(200)]) {
			assert.equal(clipboardTable('', text), null);
		}
		assert.equal(clipboardTable('<table><tr><td colspan="2">a</td></tr></table>', 'A\tB'), null);
		assert.equal(clipboardTable('<div>A</div>', 'A\tB'), clipboardTable('', 'A\tB'));
	});

	test('pastes once at the original selection and undoes as one edit', { timeout: 120_000 }, async () => {
		const monaco = await loadMonaco();
		const host = document.createElement('div');
		document.body.appendChild(host);
		const editor = monaco.editor.create(host, { value: 'abc', occurrencesHighlight: 'off' });
		const failed = vi.fn();
		const reads: PromiseWithResolvers<[string, string]>[] = [];
		const paste = createTablePaste(() => {
			const read = Promise.withResolvers<[string, string]>();
			reads.push(read);
			return read.promise;
		}, failed);
		try {
			editor.setSelection(new monaco.Selection(1, 2, 1, 3));
			const first = paste(editor);
			const last = paste(editor);
			reads[1].resolve(['', 'A\tB']);
			await last;
			reads[0].resolve(['', 'X\tY']);
			await first;
			assert.equal(editor.getValue({ preserveBOM: false, lineEnding: '\n' }), 'a\n\n| A   | B   |\n| --- | --- |\n\nc');
			editor.trigger('test', 'undo', null);
			assert.equal(editor.getValue(), 'abc');

			const pending = paste(editor);
			reads[2].reject(new Error());
			await pending;
			assert.equal(failed.mock.calls.length, 1);
			assert.equal(editor.getValue(), 'abc');

			editor.setValue('| A | B |\n| --- | --- |\n| a | b |\n');
			editor.setPosition({ lineNumber: 4, column: 1 });
			const next = paste(editor);
			reads[3].resolve(['', 'X\tY']);
			await next;
			assert.equal(parseTableAt(editor.getModel()!, 5)?.startLine, 5);
		} finally {
			editor.dispose();
			host.remove();
		}
	});

	test('changing tabs, selection, content or write access cancels the pending edit', async () => {
		const monaco = await loadMonaco();
		const host = document.createElement('div');
		document.body.appendChild(host);
		const original = monaco.editor.createModel('abc');
		const editor = monaco.editor.create(host, { model: original, occurrencesHighlight: 'off' });
		const paste = createTablePaste(async () => ['', 'A\tB'], assert.fail);
		try {
			for (const change of [
				() => { editor.setModel(null); editor.setModel(original); },
				() => editor.setPosition({ lineNumber: 1, column: 2 }),
				() => editor.setValue('changed'),
				() => editor.updateOptions({ readOnly: true }),
			]) {
				const pending = paste(editor);
				change();
				const expected = editor.getValue();
				await pending;
				assert.equal(editor.getValue(), expected);
			}
		} finally {
			editor.dispose();
			original.dispose();
			host.remove();
		}
	});
});

/*
 * AltGr inside the editor.
 *
 * Windows sends AltGr as Ctrl+Alt with the AltGraph modifier on, so on a
 * Polish layout AltGr+Z (ż) is also Ctrl+Alt+Z, the editor's Zen mode chord.
 * Monaco's standalone keybinding service resolves a keystroke from
 * ctrl/shift/alt/meta and the key code alone (`resolveKeyboardEvent` in
 * standaloneServices.js); it reads `altGraphKey` into its event and never
 * looks at it again. The first test shows that against the installed Monaco;
 * the rest hold Editor.svelte to the guard the second test shows works.
 *
 * What jsdom cannot say is whether WebView2 reports AltGraph for AltGr. The
 * events here set it by hand.
 */
describe('AltGr in Monaco', () => {
	function keydown(target: Element, key: string, code: string, keyCode: number, altGraph: boolean): KeyboardEvent {
		const event = new KeyboardEvent('keydown', {
			key,
			code,
			keyCode,
			ctrlKey: true,
			altKey: true,
			modifierAltGraph: altGraph,
			bubbles: true,
			cancelable: true,
		} as KeyboardEventInit);
		target.dispatchEvent(event);
		return event;
	}

	test('Monaco runs a Ctrl+Alt action for AltGr unless a context key stops it', { timeout: 120_000 }, async () => {
		const monaco = await loadMonaco();
		const host = document.createElement('div');
		document.body.appendChild(host);
		// Word highlighting leaves a cancelled promise unhandled on dispose.
		const editor = monaco.editor.create(host, { value: '', occurrencesHighlight: 'off' });
		editor.focus();
		const input = document.activeElement;
		assert.ok(input && host.contains(input), 'the editor input must have focus for its keybindings to fire');

		const altGraphChord = editor.createContextKey<boolean>('altGraphChord', false);
		editor.onKeyDown((e) => altGraphChord.set(isAltGraphChord(e.browserEvent)));

		let unguarded = 0;
		let guarded = 0;
		editor.addAction({
			id: 'unguarded',
			label: 'unguarded',
			keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyZ],
			run: () => void unguarded++,
		});
		editor.addAction({
			id: 'guarded',
			label: 'guarded',
			keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyT],
			keybindingContext: '!altGraphChord',
			run: () => void guarded++,
		});

		// Without a guard, AltGr+Z is the chord and the character is swallowed.
		const altGrZ = keydown(input, 'ż', 'KeyZ', 90, true);
		assert.equal(unguarded, 1);
		assert.equal(altGrZ.defaultPrevented, true);

		// With it, the key is left to the browser to type.
		const altGrT = keydown(input, 'ţ', 'KeyT', 84, true);
		assert.equal(guarded, 0);
		assert.equal(altGrT.defaultPrevented, false);

		// A real Ctrl+Alt still runs the action.
		keydown(input, 't', 'KeyT', 84, false);
		assert.equal(guarded, 1);

		editor.dispose();
		host.remove();
	});
});

/*
 * The case shortcuts (#1093). Upper and lower case run Monaco's own
 * transformToUppercase / Lowercase, so these run the app's actions on the
 * installed Monaco: an upgrade that dropped or renamed one would leave its chord
 * doing nothing. Title case is the app's own.
 */
describe('case shortcuts', () => {
	const sel = (line: number, from: number, to: number) => ({
		selectionStartLineNumber: line,
		selectionStartColumn: from,
		positionLineNumber: line,
		positionColumn: to,
	});

	/** Runs the app's action `id` on `text` with `selections`; returns the editor, for undo. */
	async function run(id: string, text: string, selections: ReturnType<typeof sel>[]) {
		const monaco = await loadMonaco();
		const host = document.createElement('div');
		document.body.appendChild(host);
		const editor = monaco.editor.create(host, { value: text, occurrencesHighlight: 'off', minimap: { enabled: false } });
		const deps = new Proxy({ monaco, isMac: false, settings: {} } as Record<string, unknown>, {
			get: (target, key) => (typeof key === 'string' && key in target ? target[key] : () => undefined),
		}) as unknown as EditorActionDeps;
		for (const action of editorActions(deps, 'en')) editor.addAction(action);
		editor.setSelections(selections);
		const action = editor.getAction(id);
		assert.ok(action, `${id} is registered`);
		const version = editor.getModel()?.getAlternativeVersionId();
		await action.run();
		return {
			value: editor.getValue(),
			edited: editor.getModel()?.getAlternativeVersionId() !== version,
			undo: () => (editor.trigger('test', 'undo', null), editor.getValue()),
			dispose: () => (editor.dispose(), host.remove()),
		};
	}

	test('each shortcut transforms every selection', { timeout: 120_000 }, async () => {
		const text = 'élAN vital\nmIXED case';
		for (const [id, expected] of [
			['case-uppercase', 'ÉLAN VITAL\nMIXED CASE'],
			['case-lowercase', 'élan vital\nmixed case'],
			['case-titleCase', 'Élan Vital\nMixed Case'],
		]) {
			const result = await run(id, text, [sel(1, 1, 11), sel(2, 1, 11)]);
			assert.equal(result.value, expected, id);
			result.dispose();
		}
	});

	test('title case keeps the letter after a typographic apostrophe lower case', { timeout: 120_000 }, async () => {
		// Monaco's transformToTitlecase gives `Don’T`, which is why title case is the app's own.
		const result = await run('case-titleCase', 'don’t STOP', [sel(1, 1, 11)]);
		assert.equal(result.value, 'Don’t Stop');
		result.dispose();
	});

	test('title case on text already in title case adds no undo step', { timeout: 120_000 }, async () => {
		const result = await run('case-titleCase', 'Already Done', [sel(1, 1, 13)]);
		assert.equal(result.value, 'Already Done');
		assert.equal(result.edited, false);
		result.dispose();
	});

	test('an empty selection transforms the word under the cursor', { timeout: 120_000 }, async () => {
		const result = await run('case-uppercase', 'one two three', [sel(1, 6, 6)]);
		assert.equal(result.value, 'one TWO three');
		result.dispose();
	});

	test('one undo puts every selection back', { timeout: 120_000 }, async () => {
		const result = await run('case-uppercase', 'alpha\nbeta', [sel(1, 1, 6), sel(2, 1, 5)]);
		assert.equal(result.value, 'ALPHA\nBETA');
		assert.equal(result.undo(), 'alpha\nbeta');
		result.dispose();
	});
});

describe('editor context menu (#261)', () => {
	test('a right-click in the editor gets the editor menu, before any other rule claims it', () => {
		// Monaco takes input through a hidden `<textarea>`, so the carve-out that
		// leaves real text fields their native menu would claim every right-click
		// in the editor if it came first (#261/#266, then #207).
		const root = document.createElement('div');
		root.innerHTML = '<div class="editor-container"><div class="view-lines"><span>text</span></div><textarea class="inputarea"></textarea></div>';
		for (const target of root.querySelectorAll('span, textarea')) {
			assert.equal(contextMenuFor(target, { modalOpen: false, inApp: true }), 'editor', target.tagName);
		}
	});

	/** A pane that records which of its functions ran. */
	function recordingPane(): { pane: EditorMenuPane; calls: string[] } {
		const calls: string[] = [];
		const record = (name: string) => () => void calls.push(name);
		return {
			calls,
			pane: {
				undo: record('undo'),
				redo: record('redo'),
				cutToClipboard: record('cutToClipboard'),
				copyToClipboard: record('copyToClipboard'),
				pasteFromClipboard: record('pasteFromClipboard'),
				selectAll: record('selectAll'),
				runEditorAction: (id) => void calls.push(`runEditorAction:${id}`),
			},
		};
	}

	const click = (items: ReturnType<typeof editorContextMenuItems>, label: string) => {
		const item = items.find((entry) => entry.label === label);
		assert.ok(item?.onClick, `no "${label}" item`);
		item.onClick();
	};

	test('every label the editor menu asks for exists in every language', () => {
		// A missing key does not throw: `t()` falls back to English, so a
		// forgotten locale shows one English item in an otherwise translated
		// menu (#261). Each label must be one the language itself defines.
		for (const [code, table] of Object.entries(translations)) {
			const own = new Set(Object.values(table.menu ?? {}));
			for (const item of editorContextMenuItems(() => null, code as LanguageCode, 'linux')) {
				if (item.label) assert.ok(own.has(item.label), `${code}: "${item.label}" is not in its own menu table`);
			}
		}
	});

	test('the editor menu runs the same three functions the keyboard runs', () => {
		// One implementation per operation is the whole point: six entry points
		// (three keys, three menu items) and three functions. A menu item wired to
		// its own inline implementation would drift from the shortcut silently.
		const { pane, calls } = recordingPane();
		const items = editorContextMenuItems(() => pane, 'en', 'macos');

		click(items, 'Cut');
		click(items, 'Copy');
		click(items, 'Paste');

		assert.deepEqual(calls, ['cutToClipboard', 'copyToClipboard', 'pasteFromClipboard']);
	});

	test('the two Monaco entries this app can use survive drawing our own menu', async () => {
		// Drawing the menu ourselves means every item Monaco used to contribute is
		// gone unless it is put back, and two of them work without a language
		// provider — so they were there, and vanished, and were noticed only
		// because someone went looking for them.
		//
		// The rest (Go to Symbol, Quick Fix, Refactor, Format, Rename) are gated on
		// providers Markdown has none of and never appeared in this app.
		//
		// Through the app's own translations, which is a gain rather than parity:
		// Monaco's menu is English whatever language the app is in.
		await loadLocale('zh-TW');
		const { pane, calls } = recordingPane();
		const items = editorContextMenuItems(() => pane, 'zh-TW', 'windows');

		click(items, t('menu.commandPalette', 'zh-TW'));
		click(items, t('menu.changeAllOccurrences', 'zh-TW'));

		assert.notEqual(t('menu.commandPalette', 'zh-TW'), 'Command Palette');
		assert.deepEqual(calls, ['runEditorAction:editor.action.quickCommand', 'runEditorAction:editor.action.changeAll']);
	});
});
