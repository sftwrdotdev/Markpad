import type { ColorKey } from './settingsPanes.js';

/**
 * What each colour setting shows while it follows the theme: the same
 * `var()` chain the stylesheet uses with the setting's own variable left
 * unset, so the swatch is the colour the preview is drawing right now.
 */
export const FOLLOWED_COLOR_EXPR: Readonly<Record<ColorKey, string>> = {
	previewSelectionColor: 'var(--md-selection, rgba(78, 179, 226, 0.2))',
	previewQuoteBackground: 'var(--md-quote-bg, transparent)',
	previewQuoteBorder: 'var(--md-quote-border, var(--color-border-default))',
	codeLineNumberColor: 'var(--md-code-line-number, var(--color-fg-muted))',
	headingColor1: 'var(--md-heading, var(--color-fg-default))',
	headingColor2: 'var(--md-heading, var(--color-fg-default))',
	headingColor3: 'var(--md-heading, var(--color-fg-default))',
	headingColor4: 'var(--md-heading, var(--color-fg-default))',
	headingColor5: 'var(--md-heading, var(--color-fg-default))',
	headingColor6: 'var(--md-heading, var(--color-fg-muted))',
};

const hex2 = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0');

/**
 * A computed colour as hex: `#rrggbb`, or `#rrggbbaa` when it is not opaque.
 * Reads the `rgb()`/`rgba()` and `color(srgb …)` forms a browser computes to;
 * anything else is null.
 */
export function cssColorToHex(css: string): string | null {
	const value = css.trim().toLowerCase();
	if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(value)) return value;
	let rgba: number[] | null = null;
	const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(value);
	if (rgb) {
		const alpha = rgb[4] === undefined ? 1 : rgb[4].endsWith('%') ? parseFloat(rgb[4]) / 100 : parseFloat(rgb[4]);
		rgba = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), alpha];
	}
	const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/.exec(value);
	if (srgb) rgba = [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, srgb[4] === undefined ? 1 : Number(srgb[4])];
	if (!rgba || rgba.some(Number.isNaN)) return null;
	const [r, g, b, a] = rgba;
	return `#${hex2(r)}${hex2(g)}${hex2(b)}${a >= 1 ? '' : hex2(a * 255)}`;
}

/**
 * The colour `expression` computes to right now, as hex, read from a probe
 * inside a `.markdown-body` so it sees the same variables the preview does.
 */
export function resolveCssColor(expression: string, doc: Document = document): string | null {
	const host = doc.createElement('div');
	host.className = 'markdown-body';
	host.setAttribute('aria-hidden', 'true');
	host.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden';
	const probe = doc.createElement('span');
	probe.style.setProperty('color', expression);
	host.appendChild(probe);
	doc.body.appendChild(host);
	try {
		return cssColorToHex(doc.defaultView?.getComputedStyle(probe).color ?? '');
	} finally {
		host.remove();
	}
}

/**
 * What the user typed in a colour's hex field. `''` follows the theme again,
 * a hex colour (with or without `#`, 3, 4, 6 or 8 digits) is the colour in
 * lower case with its `#`, and anything else is `null`: not a colour.
 */
export function parseHexInput(text: string): string | null {
	const value = text.trim().toLowerCase();
	if (!value) return '';
	const hex = value.startsWith('#') ? value : `#${value}`;
	return /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(hex) ? hex : null;
}

/** The `#rrggbb` a native colour picker can show for any hex colour. */
export function pickerHex(hex: string): string {
	const value = hex.toLowerCase();
	if (/^#[0-9a-f]{3,4}$/.test(value)) return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
	return /^#[0-9a-f]{6}/.test(value) ? value.slice(0, 7) : '#888888';
}
