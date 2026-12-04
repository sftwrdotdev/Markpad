import { isSafeCssColor } from './theme.js';
import { MediaQuery } from 'svelte/reactivity';
import { THEME_COLOR_SLOTS } from './themeColorSlots.js';

/** What the Theme page decides for the theme on screen. A colour it does not name follows the theme. */
export interface ColorSettings {
	/** The changed colours of the current theme, by CSS variable. */
	overrides: Readonly<Record<string, string>>;
	coloredHeadings: boolean;
	/** h1 to h6, in order. */
	headings: readonly string[];
}

const HEADING_VARS = ['--md-h1', '--md-h2', '--md-h3', '--md-h4', '--md-h5', '--md-h6'] as const;

/** Every variable this module may write, so one that no longer applies is removed. */
export const COLOR_VARS: readonly string[] = [...THEME_COLOR_SLOTS.map((slot) => slot.cssVar), ...HEADING_VARS];

/**
 * The variables the settings ask for. A value that is empty or not a plain
 * colour is left out: it would otherwise reach a stylesheet through a setting
 * file the user imported, and an empty one means "follow the theme".
 */
export function colorVariables(colors: ColorSettings): Record<string, string> {
	const vars: Record<string, string> = {};
	const set = (name: string, value: string) => {
		if (isSafeCssColor(value)) vars[name] = value.trim();
	};
	for (const slot of THEME_COLOR_SLOTS) set(slot.cssVar, colors.overrides[slot.cssVar] ?? '');
	if (colors.coloredHeadings) HEADING_VARS.forEach((name, i) => set(name, colors.headings[i] ?? ''));
	return vars;
}

/**
 * Writes the colour settings onto the root element as inline custom
 * properties, which outrank the `:root[data-theme="vscode"]` rule an imported
 * theme brings. A variable the settings no longer ask for is removed, so the
 * theme's value (or the stylesheet's default) shows again.
 */
export function applyColorVariables(root: HTMLElement, colors: ColorSettings): void {
	const vars = colorVariables(colors);
	for (const name of COLOR_VARS) {
		if (name in vars) root.style.setProperty(name, vars[name]);
		else root.style.removeProperty(name);
	}
}

/** Keeps the document's colour variables in step with the settings. Call during component init. */
export function followColors(getColors: () => ColorSettings, root: HTMLElement = document.documentElement): void {
	$effect(() => {
		applyColorVariables(root, getColors());
	});
}

/**
 * Whether the desktop is dark, kept current, for `themeColorKey`. A window
 * without `matchMedia` (a test DOM) reads as light.
 */
export function systemDarkQuery(): { readonly current: boolean } {
	if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return { current: false };
	return new MediaQuery('(prefers-color-scheme: dark)');
}
