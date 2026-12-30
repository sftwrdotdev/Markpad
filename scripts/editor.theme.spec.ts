import { afterEach, describe, expect, test, vi } from 'vitest';

import { defineAppThemes, monacoThemeName, updateEditorColors } from '../src/lib/utils/editorTheme.js';
import { normalizeThemeColorOverrides, THEME_COLOR_SLOTS } from '../src/lib/utils/themeColorSlots.js';
import { loadVscodeTheme } from '../src/lib/utils/theme.js';

// Module-level on purpose: vitest hoists `vi.mock` and `vi.hoisted` to the top of the file.
const defined = vi.hoisted(() => new Map<string, Record<string, string>>());

vi.mock('monaco-editor', () => ({
	editor: { setTheme: () => {}, defineTheme: (name: string, data: { colors: Record<string, string> }) => defined.set(name, data.colors) },
}));

describe('editor theme names', () => {
	test('every name the seam returns is a theme somebody defines', async () => {
		// `setTheme` on a name Monaco has never been given silently falls back to
		// `vs`. The app defines two themes when the editor mounts, and an imported
		// VS Code theme is defined when it loads.
		defineAppThemes(await import('monaco-editor'));
		const theme = JSON.stringify({ type: 'dark', colors: { 'editor.background': '#101010' } });
		expect(await loadVscodeTheme('Dark Thing', async () => theme)).toBe(true);

		for (const setting of ['system', 'light', 'dark', 'vscode:whatever']) {
			for (const prefersDark of [false, true]) {
				const name = monacoThemeName(setting, prefersDark);
				expect(defined.keys(), `nothing defines ${name}; Monaco would fall back to vs`).toContain(name);
			}
		}
	});
});

afterEach(() => {
	updateEditorColors({});
	defined.clear();
});

test('live colours and reset use the original definition of each theme', async () => {
	defineAppThemes(await import('monaco-editor'));
	const light = monacoThemeName('light', false);
	const dark = monacoThemeName('dark', false);
	const original = defined.get(light);
	expect(original?.['editor.foreground']).toBe('#000000');
	const other = defined.get(dark);
	updateEditorColors({ light: { '--color-canvas-default': '#abc', '--color-fg-default': '#123f' } });
	expect(defined.get(light)).toEqual({ ...original, 'editor.background': '#aabbcc', 'editor.foreground': '#112233ff' });
	expect(defined.get(dark)).toBe(other);
	updateEditorColors({});
	expect(defined.get(light)).toEqual(original);
});

test('a pending import takes the latest colours and a replacement import starts clean', async () => {
	const name = monacoThemeName('vscode:Ocean', false);
	const colors = { 'editor.background': '#234567', 'editorGutter.background': '#456789' };
	const file = JSON.stringify({ colors });
	const base = { ...colors, 'editor.foreground': '#D4D4D4' };
	const read = Promise.withResolvers<string>();
	const loading = loadVscodeTheme('Ocean', () => read.promise);
	updateEditorColors({ 'vscode:Ocean': { '--color-canvas-default': '#abc123' } });
	read.resolve(file);
	await loading;
	expect(defined.get(name)).toEqual({ ...base, 'editor.background': '#abc123' });
	updateEditorColors({});
	expect(defined.get(name)).toEqual(base);
	await loadVscodeTheme('Other', async () => file);
	updateEditorColors({ 'vscode:Ocean': { '--color-canvas-default': '#123456' } });
	expect(defined.get(name)).toEqual(base);
});

test('only Background and Text change Monaco, even when a preview colour shares their source', async () => {
	defineAppThemes(await import('monaco-editor'));
	const name = monacoThemeName('light', false);
	const original = defined.get(name);
	for (const { cssVar } of THEME_COLOR_SLOTS) {
		if (cssVar === '--color-canvas-default' || cssVar === '--color-fg-default') continue;
		updateEditorColors({ light: { [cssVar]: '#123456' } });
		expect(defined.get(name), cssVar).toBe(original);
	}
});

test('CSS colours from settings and a VS Code theme reach Monaco as hex and reset independently', async () => {
	const name = monacoThemeName('vscode:Ocean', false);
	const colors = { 'editor.background': 'navy', 'editor.foreground': 'rgb(255, 255, 255)' };
	await loadVscodeTheme('Ocean', async () => JSON.stringify({ colors }));
	const original = { 'editor.background': '#000080', 'editor.foreground': '#ffffff' };
	expect(defined.get(name)).toEqual(original);
	updateEditorColors(normalizeThemeColorOverrides({
		'vscode:Ocean': { '--color-canvas-default': 'rgb(255, 0, 0)', '--color-fg-default': 'blue' },
	}));
	expect(defined.get(name)).toEqual({ 'editor.background': '#ff0000', 'editor.foreground': '#0000ff' });
	updateEditorColors({});
	expect(defined.get(name)).toEqual(original);
});
