import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import { KeyCode } from 'monaco-editor/esm/vs/editor/common/standalone/standaloneEnums.js';
import { KeyMod } from 'monaco-editor/esm/vs/editor/common/services/editorBaseApi.js';

import { chordOfKeystroke, isChord, keystrokeOfChord, normalizeChord, monacoKeybindingOf, type ChordKeystroke } from '../src/lib/utils/chords.js';
import { editorActions, type EditorActionDeps } from '../src/lib/utils/editorActions.js';
import { buildMenuModel, type MenuNode } from '../src/lib/utils/appMenu.js';
import {
	chordOwner,
	isRebindable,
	normalizeShortcutOverrides,
	setShortcutOverrideSource,
	shortcutLabel,
	shortcutSections,
	SHORTCUTS,
	type ShortcutOverrides,
} from '../src/lib/utils/shortcuts.js';
import { viewerCommandFor, type KeyContext } from '../src/lib/utils/viewerKeymap.js';

// Shortcuts the user records in Settings → Shortcuts: which keystroke records
// which chord, and that every reader of the registry (panel, menu, document
// keymap, editor) answers the recorded chord instead of the default.

function stroke(key: string, code: string, mods: Partial<Pick<ChordKeystroke, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>> = {}): ChordKeystroke {
	return { key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods };
}

function context(osType: KeyContext['osType'], extra: Partial<KeyContext> = {}): KeyContext {
	return { mode: 'app', osType, isSplit: false, overlayOpen: false, dialogOpen: false, isEditing: false, editorHasFocus: false, ...extra };
}

function useOverrides(overrides: ShortcutOverrides) {
	setShortcutOverrideSource(() => overrides);
}

afterEach(() => useOverrides({}));

describe('recording a chord from a keystroke', () => {
	test('Mod is Cmd on macOS and Ctrl elsewhere; a literal Control on macOS is Ctrl', () => {
		assert.equal(chordOfKeystroke(stroke('j', 'KeyJ', { metaKey: true }), 'macos'), 'Mod+J');
		assert.equal(chordOfKeystroke(stroke('j', 'KeyJ', { ctrlKey: true }), 'windows'), 'Mod+J');
		assert.equal(chordOfKeystroke(stroke('j', 'KeyJ', { ctrlKey: true }), 'macos'), 'Ctrl+J');
		assert.equal(chordOfKeystroke(stroke('J', 'KeyJ', { metaKey: true, altKey: true, shiftKey: true }), 'macos'), 'Mod+Alt+Shift+J');
	});

	test('a modifier alone, a bare key, AltGr and the Windows key record nothing', () => {
		assert.equal(chordOfKeystroke(stroke('Meta', 'MetaLeft', { metaKey: true }), 'macos'), null);
		assert.equal(chordOfKeystroke(stroke('j', 'KeyJ'), 'windows'), null);
		assert.equal(chordOfKeystroke(stroke('J', 'KeyJ', { shiftKey: true }), 'windows'), null);
		assert.equal(chordOfKeystroke({ ...stroke('ż', 'KeyZ', { ctrlKey: true, altKey: true }), getModifierState: (k) => k === 'AltGraph' }, 'windows'), null);
		assert.equal(chordOfKeystroke(stroke('j', 'KeyJ', { metaKey: true }), 'windows'), null);
		// A function key needs no modifier.
		assert.equal(chordOfKeystroke(stroke('F6', 'F6'), 'windows'), 'F6');
	});

	test('a letter is the letter typed; other keys are read by position', () => {
		// AZERTY: the key at KeyQ types `a`, and records A.
		assert.equal(chordOfKeystroke(stroke('a', 'KeyQ', { ctrlKey: true }), 'windows'), 'Mod+A');
		// Russian: Cyrillic on KeyJ records the US letter of the key.
		assert.equal(chordOfKeystroke(stroke('о', 'KeyJ', { ctrlKey: true }), 'windows'), 'Mod+J');
		// Shift+. types `>`, and records the key: `.`.
		assert.equal(chordOfKeystroke(stroke('>', 'Period', { ctrlKey: true, shiftKey: true }), 'windows'), 'Mod+Shift+.');
	});

	test('a recorded chord turns back into a keystroke that records the same chord', () => {
		for (const chord of ['Mod+J', 'Mod+Alt+Shift+K', 'Ctrl+Tab', 'Mod+,', 'Mod+Alt+Left', 'F6', 'Mod+0']) {
			for (const platform of ['macos', 'windows'] as const) {
				assert.equal(chordOfKeystroke(keystrokeOfChord(chord, platform), platform), normalizeChord(chord, platform), `${chord} on ${platform}`);
			}
		}
	});

	test('a chord becomes the Monaco keybinding of the same keys', () => {
		const monaco = { KeyMod, KeyCode };
		assert.equal(monacoKeybindingOf('Mod+Alt+J', monaco, 'macos'), KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyJ);
		assert.equal(monacoKeybindingOf('Ctrl+J', monaco, 'macos'), KeyMod.WinCtrl | KeyCode.KeyJ);
		assert.equal(monacoKeybindingOf('Ctrl+J', monaco, 'windows'), KeyMod.CtrlCmd | KeyCode.KeyJ);
		assert.equal(monacoKeybindingOf('Mod+Shift+.', monaco, 'windows'), KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Period);
	});
});

describe('which rows can be rebound', () => {
	test('commands are; contextual keys, Monaco-bound rows and Quit are not', () => {
		const byId = new Map(SHORTCUTS.map((entry) => [entry.id, entry]));
		assert.equal(isRebindable(byId.get('file-open')!), true);
		assert.equal(isRebindable(byId.get('fmt-bold')!), true);
		assert.equal(isRebindable(byId.get('edit-cut')!), false);
		for (const entry of SHORTCUTS.filter((row) => row.group === 'keys')) assert.equal(isRebindable(entry), false, entry.id);
	});

	test('an override on a row that cannot be rebound is ignored', () => {
		useOverrides({ 'edit-cut': ['Mod+J'] });
		assert.equal(shortcutLabel('edit-cut', 'Ctrl'), 'Ctrl+X');
	});
});

describe('a recorded chord, everywhere the registry is read', () => {
	test('the panel and the tooltip show it, and mark the row changed', () => {
		useOverrides({ 'file-open': ['Mod+Alt+J'] });
		assert.equal(shortcutLabel('file-open', 'Cmd'), 'Cmd+Opt+J');
		const row = shortcutSections('macos').flatMap((section) => section.entries).find((entry) => entry.id === 'file-open')!;
		assert.deepEqual(row.chords, ['Cmd+Opt+J']);
		assert.equal(row.changed, true);
	});

	test('an unbound row shows no chord and has no menu accelerator', () => {
		useOverrides({ 'file-open': [] });
		assert.equal(shortcutLabel('file-open', 'Cmd'), undefined);
		const items = (nodes: readonly MenuNode[]): MenuNode[] => nodes.flatMap((node) => (node.kind === 'submenu' ? items(node.items) : [node]));
		const model = buildMenuModel({ language: 'en', viewMode: 'preview', liveMode: false, hasEditorPane: false, showToc: true, showTabs: true, showEditorToolbar: true, previewFullWidth: false });
		const open = items(model).find((node) => node.kind === 'item' && 'action' in node && JSON.stringify(node.action) === JSON.stringify({ viewer: 'open-file' }));
		assert.ok(open);
		assert.equal('accelerator' in open && open.accelerator, undefined);
	});

	test('while recording, the menu drops every accelerator', () => {
		const items = (nodes: readonly MenuNode[]): MenuNode[] => nodes.flatMap((node) => (node.kind === 'submenu' ? items(node.items) : [node]));
		const model = buildMenuModel({ language: 'en', viewMode: 'preview', liveMode: false, hasEditorPane: true, showToc: true, showTabs: true, showEditorToolbar: true, previewFullWidth: false, withoutAccelerators: true });
		assert.deepEqual(items(model).filter((node) => 'accelerator' in node && node.accelerator), []);
	});

	test('the document keymap runs the row on the recorded chord, and no longer on the default', () => {
		useOverrides({ 'file-open': ['Mod+Alt+J'] });
		assert.equal(viewerCommandFor(stroke('j', 'KeyJ', { metaKey: true, altKey: true }), context('macos')), 'open-file');
		assert.equal(viewerCommandFor(stroke('o', 'KeyO', { metaKey: true }), context('macos')), null);
		assert.equal(viewerCommandFor(stroke('j', 'KeyJ', { ctrlKey: true, altKey: true }), context('windows')), 'open-file');
	});

	test("the keymap's own conditions on a row still hold for its recorded chord", () => {
		// Find answers in the preview, and leaves the editor's own Find alone.
		useOverrides({ 'app-find': ['Mod+Alt+J'] });
		assert.equal(viewerCommandFor(stroke('j', 'KeyJ', { metaKey: true, altKey: true }), context('macos')), 'find');
		assert.equal(viewerCommandFor(stroke('j', 'KeyJ', { metaKey: true, altKey: true }), context('macos', { editorHasFocus: true })), null);
	});

	test('nothing is dispatched while a dialog, or the recorder, has the keyboard', () => {
		useOverrides({ 'file-open': ['Mod+Alt+J'] });
		assert.equal(viewerCommandFor(stroke('j', 'KeyJ', { metaKey: true, altKey: true }), context('macos', { dialogOpen: true })), null);
	});

	test('a taken chord names the row that has it', () => {
		assert.equal(chordOwner('Mod+S', 'file-open', 'macos')?.id, 'file-save');
		assert.equal(chordOwner('Mod+O', 'file-open', 'macos'), undefined);
		useOverrides({ 'file-save': ['Mod+Alt+J'] });
		assert.equal(chordOwner('Mod+S', 'file-open', 'macos'), undefined);
		assert.equal(chordOwner('Mod+Alt+J', 'file-open', 'macos')?.id, 'file-save');
	});

	test('off macOS, Ctrl and Mod are one key, so a Ctrl row is found by its Mod chord', () => {
		// Next Tab is `Ctrl+Tab` in the registry; Windows records it as `Mod+Tab`.
		const nextTab = SHORTCUTS.find((row) => row.chords.includes('Ctrl+Tab'))!;
		assert.equal(chordOwner('Mod+Tab', 'file-open', 'windows')?.id, nextTab.id);
		assert.equal(chordOwner('Mod+Tab', 'file-open', 'macos'), undefined);
		useOverrides({ [nextTab.id]: ['Mod+Alt+J'] });
		assert.equal(viewerCommandFor(stroke('Tab', 'Tab', { ctrlKey: true }), context('windows')), null);
	});

	test('Zoom In takes `+` as well as `=`, so `+` cannot be recorded for another row', () => {
		assert.equal(chordOwner('Mod+Shift+=', 'file-open', 'windows')?.id, 'view-zoom-in');
		// Moved away, Zoom In gives up both spellings.
		useOverrides({ 'view-zoom-in': ['Mod+Alt+J'] });
		assert.equal(chordOwner('Mod+Shift+=', 'file-open', 'windows'), undefined);
		assert.equal(viewerCommandFor(stroke('+', 'Equal', { ctrlKey: true, shiftKey: true }), context('windows')), null);
		assert.equal(viewerCommandFor(stroke('j', 'KeyJ', { ctrlKey: true, altKey: true }), context('windows')), 'zoom-in');
	});

	test('the editor binds its action to the recorded chord, and an unbound action to none', () => {
		const deps = new Proxy({ monaco: { KeyMod, KeyCode }, isMac: true, settings: {} } as Record<string, unknown>, {
			get: (target, key) => (typeof key === 'string' && key in target ? target[key] : () => undefined),
		}) as unknown as EditorActionDeps;
		useOverrides({ 'fmt-bold': ['Mod+Alt+J'], 'fmt-italic': [], 'paste-alternate-url-format': ['Mod+Shift+V'] });
		const actions = new Map(editorActions(deps, 'en').map((action) => [action.id, action]));
		assert.deepEqual(actions.get('fmt-bold')?.keybindings, [KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyJ]);
		assert.deepEqual(actions.get('paste-alternate-url-format')?.keybindings, [KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyV]);
		assert.deepEqual(actions.get('fmt-italic')?.keybindings, []);
		assert.deepEqual(actions.get('fmt-underline')?.keybindings, [KeyMod.CtrlCmd | KeyCode.KeyU]);
	});
});

describe('stored overrides', () => {
	test('a chord with no key, or not a chord at all, is dropped on load', () => {
		assert.equal(isChord('Mod+Alt+J'), true);
		assert.equal(isChord('F6'), true);
		assert.equal(isChord('Mod'), false);
		assert.equal(isChord('Mod+Mod+J'), false);
		assert.equal(isChord('Hyper+J'), false);
		assert.deepEqual(
			normalizeShortcutOverrides({ 'file-open': ['Mod'], 'file-save': ['Mod+Alt+S'], 'file-new': [], 'x': 'Mod+J' }),
			{ 'file-save': ['Mod+Alt+S'], 'file-new': [] },
		);
	});
});
