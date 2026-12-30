import type { TranslationKey, TranslationKeyIn } from './i18n.js';
import { isSafeCssColor } from './themeColorValidation.js';

export type ThemeColorGroup = 'window' | 'status' | 'previewText' | 'previewBlocks' | 'code';

/**
 * One colour the Theme page lists. `cssVar` is the variable the app draws
 * with, `source` the VS Code colour or token scope an imported theme fills it
 * from, and `fallback` what the stylesheet draws when the variable is unset
 * (the built-in themes leave the preview's `--md-*` variables unset).
 */
export interface ThemeColorSlot {
	// An import source can be shared by settings with different override targets.
	readonly target: 'css' | 'css+monaco';
	readonly cssVar: string;
	readonly labelKey: TranslationKey;
	readonly group: ThemeColorGroup;
	readonly source: string;
	readonly fallback?: string;
}

const slot = (
	target: ThemeColorSlot['target'],
	group: ThemeColorGroup,
	cssVar: string,
	labelKey: TranslationKeyIn<'settings'>,
	source: string,
	fallback?: string,
): ThemeColorSlot => ({
	target,
	group,
	cssVar,
	labelKey: `settings.${labelKey}` as TranslationKey,
	source,
	fallback,
});

/**
 * Every colour an imported VS Code theme sets that the app draws with, in the
 * order the Theme page lists them. A variable the theme writes but nothing
 * draws with is left out: changing it would change nothing.
 */
export const THEME_COLOR_SLOTS: readonly ThemeColorSlot[] = [
	slot('css+monaco', 'window', '--color-canvas-default', 'colorBackground', 'editor.background'),
	slot('css', 'window', '--color-canvas-subtle', 'colorBackgroundSubtle', 'sideBar.background'),
	slot('css', 'window', '--color-canvas-overlay', 'colorBackgroundOverlay', 'editorWidget.background'),
	slot('css', 'window', '--tab-active-bg', 'colorTabActive', 'tab.activeBackground'),
	slot('css', 'window', '--color-neutral-muted', 'colorHover', 'button.secondaryBackground'),
	slot('css+monaco', 'window', '--color-fg-default', 'colorText', 'editor.foreground'),
	slot('css', 'window', '--color-fg-muted', 'colorTextMuted', 'descriptionForeground'),
	slot('css', 'window', '--color-fg-subtle', 'colorTextSubtle', 'disabledForeground'),
	slot('css', 'window', '--color-border-default', 'colorBorder', 'activityBar.border'),
	slot('css', 'window', '--color-border-muted', 'colorBorderMuted', 'sideBarSectionHeader.border'),
	slot('css', 'window', '--color-window-border-top', 'colorWindowTop', 'titleBar.activeBackground'),
	slot('css', 'window', '--color-accent-fg', 'colorAccent', 'textLink.foreground'),
	slot('css', 'window', '--color-accent-emphasis', 'colorAccentEmphasis', 'textLink.activeForeground'),
	slot('css', 'window', '--color-btn-fg', 'colorButtonText', 'button.foreground'),
	slot('css', 'status', '--color-success-fg', 'colorSuccess', 'terminal.ansiGreen'),
	slot('css', 'status', '--color-attention-fg', 'colorAttention', 'terminal.ansiYellow'),
	slot('css', 'status', '--color-danger-fg', 'colorDanger', 'terminal.ansiRed'),
	slot('css', 'status', '--color-done-fg', 'colorDone', 'terminal.ansiMagenta'),
	slot('css', 'previewText', '--md-heading', 'colorHeading', 'markup.heading', 'var(--color-fg-default)'),
	slot('css', 'previewText', '--md-strong', 'colorStrong', 'markup.bold', 'var(--color-fg-default)'),
	slot('css', 'previewText', '--md-emph', 'colorEmph', 'markup.italic', 'var(--color-fg-default)'),
	slot('css', 'previewText', '--md-code', 'colorInlineCode', 'markup.inline.raw', 'var(--color-fg-default)'),
	slot('css', 'previewText', '--md-link', 'colorLink', 'markup.underline.link', 'var(--color-accent-fg)'),
	slot('css', 'previewText', '--md-strike', 'colorStrike', 'markup.strikethrough', 'var(--color-fg-default)'),
	slot('css', 'previewText', '--md-quote', 'colorQuoteText', 'markup.quote', 'var(--color-fg-muted)'),
	slot('css', 'previewText', '--md-selection', 'previewSelectionColor', 'editor.selectionBackground', 'rgba(78, 179, 226, 0.2)'),
	slot('css', 'previewBlocks', '--md-quote-bg', 'previewQuoteBackground', 'textBlockQuote.background', 'transparent'),
	slot('css', 'previewBlocks', '--md-quote-border', 'previewQuoteBorder', 'textBlockQuote.border', 'var(--color-border-default)'),
	slot('css', 'previewBlocks', '--md-code-line-number', 'codeLineNumberColor', 'editorLineNumber.foreground', 'var(--color-fg-muted)'),
	slot('css', 'code', '--hljs-comment', 'colorCodeComment', 'descriptionForeground'),
	slot('css', 'code', '--hljs-keyword', 'colorCodeKeyword', 'textLink.foreground'),
	slot('css', 'code', '--hljs-string', 'colorCodeString', 'terminal.ansiGreen'),
	slot('css', 'code', '--hljs-title', 'colorCodeTitle', 'terminal.ansiYellow'),
	slot('css', 'code', '--hljs-variable', 'colorCodeVariable', 'editor.foreground'),
];

export const THEME_COLOR_VARS: ReadonlySet<string> = new Set(THEME_COLOR_SLOTS.map((s) => s.cssVar));

export function themeColorSlot(cssVar: string): ThemeColorSlot | undefined {
	return THEME_COLOR_SLOTS.find((s) => s.cssVar === cssVar);
}

/** The CSS a probe reads to show a slot's current colour. */
export function themeColorExpression(slot: ThemeColorSlot): string {
	return slot.fallback ? `var(${slot.cssVar}, ${slot.fallback})` : `var(${slot.cssVar})`;
}

/**
 * Which theme a set of colour changes belongs to. Changes are kept per theme,
 * because a background picked for a dark theme is wrong on a light one.
 * `system` is whichever of light and dark the desktop shows now.
 */
export function themeColorKey(theme: string, prefersDark: boolean): string {
	if (theme === 'system') return prefersDark ? 'dark' : 'light';
	return theme;
}

/** `themeColorKey` for the desktop's appearance at this moment, for a one-off action such as a reset. */
export function currentThemeColorKey(theme: string): string {
	const prefersDark = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
	return themeColorKey(theme, prefersDark);
}

/** Changes by theme key, then by CSS variable. */
export type ThemeColorOverrides = Record<string, Record<string, string>>;

/**
 * Stored changes, keeping only known variables with plain colour values: the
 * record can arrive from a settings file the user imported, and its values
 * end up in the document's styles.
 */
export function normalizeThemeColorOverrides(raw: unknown): ThemeColorOverrides {
	const result: ThemeColorOverrides = {};
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
	for (const [theme, colors] of Object.entries(raw as Record<string, unknown>)) {
		if (!colors || typeof colors !== 'object' || Array.isArray(colors)) continue;
		const kept: Record<string, string> = {};
		for (const [name, value] of Object.entries(colors as Record<string, unknown>)) {
			if (THEME_COLOR_VARS.has(name) && typeof value === 'string' && isSafeCssColor(value)) kept[name] = value.trim();
		}
		if (Object.keys(kept).length > 0) result[theme] = kept;
	}
	return result;
}

/** `overrides` with one colour set, or removed when `value` is empty. */
export function withThemeColor(overrides: ThemeColorOverrides, theme: string, cssVar: string, value: string): ThemeColorOverrides {
	const colors = { ...(overrides[theme] ?? {}) };
	if (value) colors[cssVar] = value;
	else delete colors[cssVar];
	const next = { ...overrides };
	if (Object.keys(colors).length > 0) next[theme] = colors;
	else delete next[theme];
	return next;
}
