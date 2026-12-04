import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { COLOR_VARS } from '../src/lib/utils/colorsEffect.svelte.js';
import { EDITOR_HEADING_SCALE, editorHeadingClass, editorHeadingSizeClass, editorHeadingStyles } from '../src/lib/utils/editorHeadings.js';
import { readSource } from './sourceTree.js';

const anchors = [1, 2, 3, 4, 5, 6].map((level) => ({ line: level * 10, level }));
const font = { fontSize: 14, lineHeight: 20 };

describe('editor heading styles (#171)', () => {
	test('with both off, no heading line gets anything', () => {
		assert.deepEqual(editorHeadingStyles(anchors, { colored: false, sized: false, ...font }), []);
	});

	test('coloured headings give each level its own class and leave the size alone', () => {
		const styles = editorHeadingStyles(anchors, { colored: true, sized: false, ...font });
		assert.deepEqual(
			styles.map((s) => [s.line, s.className, s.fontSize, s.lineHeight]),
			anchors.map((a) => [a.line, `md-editor-h${a.level}`, undefined, undefined]),
		);
	});

	test('heading sizes scale the font and the line together, h1 largest, h5 and h6 at body size', () => {
		const styles = editorHeadingStyles(anchors, { colored: false, sized: true, ...font });
		assert.deepEqual(
			styles.map((s) => [s.line, s.fontSize, s.lineHeight, s.className]),
			[
				[10, '22.4px', 32, 'md-editor-size-h1'],
				[20, '19.6px', 28, 'md-editor-size-h2'],
				[30, '16.8px', 24, 'md-editor-size-h3'],
				[40, '15.4px', 22, 'md-editor-size-h4'],
			],
		);
		for (let i = 1; i < EDITOR_HEADING_SCALE.length; i++) {
			assert.ok(EDITOR_HEADING_SCALE[i] <= EDITOR_HEADING_SCALE[i - 1], `h${i + 1} is not larger than h${i}`);
		}
	});

	test('the size follows the editor font, so zoom keeps the proportions', () => {
		const [h1] = editorHeadingStyles([{ line: 1, level: 1 }], { colored: false, sized: true, fontSize: 28, lineHeight: 40 });
		assert.equal(h1.fontSize, '44.8px');
		assert.equal(h1.lineHeight, 64);
	});

	test('both on: one style per heading carries the class and the size', () => {
		const styles = editorHeadingStyles(anchors, { colored: true, sized: true, ...font });
		assert.equal(styles.length, 6);
		assert.deepEqual([styles[0].className, styles[0].fontSize], ['md-editor-h1 md-editor-size-h1', '22.4px']);
		assert.deepEqual([styles[5].className, styles[5].fontSize], ['md-editor-h6', undefined]);
	});

	test('a level outside 1 to 6 is skipped', () => {
		assert.deepEqual(editorHeadingStyles([{ line: 1, level: 0 }, { line: 2, level: 7 }], { colored: true, sized: true, ...font }), []);
	});

	test('each size class draws the factor Monaco lays the line out with', () => {
		// Monaco sizes the line from the decoration's fontSize but draws the
		// glyphs from CSS; if the two factors differ, the caret and selection
		// land beside the characters.
		const css = readSource('src/lib/components/Editor.svelte');
		EDITOR_HEADING_SCALE.forEach((scale, i) => {
			const rule = new RegExp(`\\.monaco-editor \\.${editorHeadingSizeClass(i + 1)}\\)\\s*\\{\\s*font-size: ([\\d.]+)em;`);
			const found = css.match(rule);
			if (scale === 1) assert.equal(found, null, `h${i + 1} is body size and needs no rule`);
			else assert.equal(Number(found?.[1]), scale, `h${i + 1} draws at ${found?.[1]}em but is laid out at ${scale}`);
		});
	});

	test('each level class reads the heading colour the Theme page writes', () => {
		const css = readSource('src/lib/components/Editor.svelte');
		for (let level = 1; level <= 6; level++) {
			const cssVar = `--md-h${level}`;
			assert.ok(COLOR_VARS.includes(cssVar), `${cssVar} is not a variable the colour settings write`);
			const rule = new RegExp(`\\.monaco-editor \\.${editorHeadingClass(level)}\\)\\s*\\{\\s*color: var\\(${cssVar}\\);`);
			assert.match(css, rule, `h${level} has no editor colour rule`);
		}
	});
});
