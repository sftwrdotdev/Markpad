import type { HeadingAnchor } from '../bindings.js';

/**
 * How much larger each heading level is drawn in the editor, h1 first. Close
 * to the preview's steps, kept smaller so a heading still reads as a line of
 * source; h5 and h6 stay at the body size, as in the preview.
 */
export const EDITOR_HEADING_SCALE: readonly number[] = [1.6, 1.4, 1.2, 1.1, 1, 1];

/** The class that colours a heading level in the editor, from the preview's `--md-h1`…`--md-h6`. */
export function editorHeadingClass(level: number): string {
	return `md-editor-h${level}`;
}

/**
 * The class that draws a heading level larger. Monaco's decoration `fontSize`
 * only sizes the line for layout and cursor placement; the glyphs take their
 * size from CSS, so the class sets the same factor in `em`.
 */
export function editorHeadingSizeClass(level: number): string {
	return `md-editor-size-h${level}`;
}

export type EditorHeadingStyle = {
	/** 1-based line the heading's text is on. */
	line: number;
	className?: string;
	/** Font size in px, as Monaco measures the line; the size class draws the same. */
	fontSize?: string;
	/** Line height in px, for the line the heading is on. */
	lineHeight?: number;
};

/**
 * What each heading line gets in the editor: a colour class when coloured
 * headings are on, a larger font and line when heading sizes are on. Lines
 * that would get neither are left out, so turning both off clears them all.
 */
export function editorHeadingStyles(
	anchors: readonly Pick<HeadingAnchor, 'line' | 'level'>[],
	options: { colored: boolean; sized: boolean; fontSize: number; lineHeight: number },
): EditorHeadingStyle[] {
	const styles: EditorHeadingStyle[] = [];
	for (const { line, level } of anchors) {
		if (level < 1 || level > 6) continue;
		const scale = options.sized ? EDITOR_HEADING_SCALE[level - 1] : 1;
		const style: EditorHeadingStyle = { line };
		const classes: string[] = [];
		if (options.colored) classes.push(editorHeadingClass(level));
		if (scale !== 1) {
			classes.push(editorHeadingSizeClass(level));
			// Unrounded, so the size Monaco lays out is the size the `em` class draws.
			style.fontSize = `${Number((options.fontSize * scale).toFixed(3))}px`;
			style.lineHeight = Math.round(options.lineHeight * scale);
		}
		if (classes.length > 0) style.className = classes.join(' ');
		if (style.className || style.fontSize) styles.push(style);
	}
	return styles;
}
