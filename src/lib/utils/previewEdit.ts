
import { asRendererLine, lineCoordinates, type BufferLine, type LineCoordinates } from './lineCoordinates.js';
import { LIST_MARKER, LIST_MARKER_PREFIX, TASK_BOX } from './listSyntax.js';
import { pointAtSource, type SourceLineReader, type SourcePoint } from './previewCursor.js';

/** Inline elements that carry their own `data-sourcepos` rather than owning a block. */
const NOT_BLOCKS = new Set([
	'A', 'ABBR', 'B', 'BR', 'CODE', 'DEL', 'EM', 'HR', 'I', 'IMG', 'INPUT', 'INS',
	'KBD', 'MARK', 'S', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'U',
]);

/** Nested block containers skipped when pairing an enclosing block's own text. */
const NESTED_BLOCK_TAGS = new Set([
	'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DETAILS', 'DIV', 'DL', 'FIGURE',
	'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'LI', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'UL',
]);

const NON_EDITABLE_WIDGET_SELECTOR = [
	'.header-fold-icon',
	'.markdown-alert-title',
	'.callout-toggle',
	'.block-id-anchor',
	'.source-line-anchor',
	'input[data-task-checkbox]',
	'.code-block-header',
	'.code-gutter',
	'.katex',
	'[data-math]',
	'.mermaid-diagram',
	'.mermaid-error',
].join(', ');

const INLINE_MARKERS = ['**', '__', '~~', '++', '==', '*', '_', '`'] as const;

const LOOKAHEAD = 32;
const MAX_UNDO_ENTRIES = 100;
const COALESCE_MS = 500;

export type PreviewCaret =
	| { kind: 'source'; point: SourcePoint }
	| { kind: 'code'; startLine: number; offset: number };

export type PreviewEditIntent =
	| { kind: 'insert'; text: string; coalesce?: boolean }
	| { kind: 'newline' }
	| { kind: 'delete'; direction: 'backward' | 'forward' | 'word-backward' | 'word-forward' | 'range' };

export type PreviewEditResult =
	| { kind: 'blocked' }
	| { kind: 'noop' }
	| {
			kind: 'applied';
			nextRaw: string;
			needsRerender: boolean;
			caret: PreviewCaret;
			editStartLine: number;
			lineDelta: number;
			codeBlockStartLine?: number;
	  };

type Block = {
	el: Element;
	line: number;
	skipped: number;
	source: string;
	lineStarts: number[];
};

type Pair = { node: Text; offset: number; source: number };

function detectEol(text: string): '\r\n' | '\n' {
	return text.includes('\r\n') ? '\r\n' : '\n';
}

function buildLineStarts(text: string): number[] {
	const starts = [0];
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) starts.push(i + 1);
	}
	return starts;
}

function normalizeNewlines(text: string): string {
	return text.replace(/\r\n?/g, '\n');
}

function toDocumentEol(text: string, eol: '\r\n' | '\n'): string {
	const normalized = normalizeNewlines(text);
	return eol === '\r\n' ? normalized.replace(/\n/g, '\r\n') : normalized;
}

/** comrak reports columns as 1-based UTF-8 byte offsets; this is the UTF-16 index they point at. */
function indexOfByteColumn(text: string, column: number): number {
	let bytes = 0;
	let index = 0;
	while (index < text.length && bytes < column - 1) {
		const codePoint = text.codePointAt(index)!;
		bytes += codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
		index += codePoint > 0xffff ? 2 : 1;
	}
	return index;
}

function parseSourceposRange(el: Element): { line: number; column: number; endLine: number } | null {
	const match = el.getAttribute('data-sourcepos')?.match(/^(\d+):(\d+)-(\d+):\d+$/);
	return match ? { line: Number(match[1]), column: Number(match[2]), endLine: Number(match[3]) } : null;
}

/** The 1-based renderer line where a block's `data-sourcepos` starts, or null. */
export function codeBlockStartLine(el: Element | null | undefined): number | null {
	return el ? (parseSourceposRange(el)?.line ?? null) : null;
}

/** Marks preview chrome/widgets non-editable so inline editing never mutates them. */
export function setNonEditablePreviewWidgets(scope: Element): void {
	if (scope.matches(NON_EDITABLE_WIDGET_SELECTOR)) {
		scope.setAttribute('contenteditable', 'false');
	}
	for (const el of scope.querySelectorAll(NON_EDITABLE_WIDGET_SELECTOR)) {
		el.setAttribute('contenteditable', 'false');
	}
}

/** Keeps expanded code block line numbers aligned after lines are added/removed above them. */
export function shiftExpandedCodeLines(
	lines: ReadonlySet<number>,
	editStartLine: number,
	lineDelta: number,
): Set<number> {
	if (lineDelta === 0 || lines.size === 0) return new Set(lines);
	const next = new Set<number>();
	for (const line of lines) {
		if (line <= editStartLine) next.add(line);
		else if (line + lineDelta >= 1) next.add(line + lineDelta);
	}
	return next;
}

function elementOf(node: Node): Element | null {
	return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

function isInsideNonEditableWidget(node: Node, root: Element): boolean {
	for (let el = elementOf(node); el && el !== root; el = el.parentElement) {
		if (el.getAttribute('contenteditable') === 'false') return true;
	}
	return false;
}

function blockContaining(root: Element, node: Node, readLine: SourceLineReader): Block | null {
	for (let el = elementOf(node); el && root.contains(el); el = el.parentElement) {
		if (el.hasAttribute('data-sourcepos') && !NOT_BLOCKS.has(el.tagName)) {
			return readBlock(el, readLine);
		}
	}
	return null;
}

function readBlock(el: Element, readLine: SourceLineReader): Block | null {
	const range = parseSourceposRange(el);
	if (!range) return null;

	const first = (readLine(range.line) ?? '').replace(/\r$/, '');
	const skipped = indexOfByteColumn(first, range.column);
	const lines = [first.slice(skipped)];
	for (let line = range.line + 1; line <= range.endLine; line++) {
		lines.push((readLine(line) ?? '').replace(/\r$/, ''));
	}

	const lineStarts: number[] = [];
	let offset = 0;
	for (const text of lines) {
		lineStarts.push(offset);
		offset += text.length + 1;
	}
	return { el, line: range.line, skipped, source: lines.join('\n'), lineStarts };
}

function sameCharacter(a: string, b: string): boolean {
	return a === b || (/\s/.test(a) && /\s/.test(b));
}

function seek(source: string, char: string, from: number): number | null {
	const end = Math.min(source.length, from + LOOKAHEAD);
	for (let index = from; index < end; index++) {
		if (sameCharacter(source[index], char)) return index;
	}
	return null;
}

/** Skips over `](...)`, `][...]`, or `]]` when the walk exits a rendered `<a>`. */
function skipLinkDestination(source: string, cursor: number): number {
	if (source.slice(cursor, cursor + 2) === ']]') return cursor + 2;
	if (source[cursor] !== ']') return cursor;
	if (source[cursor + 1] === '(') {
		let depth = 1;
		let i = cursor + 2;
		while (i < source.length && depth > 0) {
			if (source[i] === '\\' && i + 1 < source.length) {
				i += 2;
				continue;
			}
			if (source[i] === '(') depth++;
			else if (source[i] === ')') depth--;
			i++;
		}
		return depth === 0 ? i : cursor;
	}
	if (source[cursor + 1] === '[') {
		const close = source.indexOf(']', cursor + 2);
		return close === -1 ? cursor : close + 1;
	}
	return cursor;
}

function nextRowStart(lineStarts: readonly number[], cursor: number): number {
	let row = 0;
	while (row + 1 < lineStarts.length && lineStarts[row + 1] <= cursor) row++;
	return row + 1 < lineStarts.length ? lineStarts[row + 1] : cursor;
}

function pairsOf(block: Block): Pair[] {
	const walker = block.el.ownerDocument.createTreeWalker(
		block.el,
		1 | 4 /* NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT */,
		{
			acceptNode(node) {
				if (node.nodeType === 1) {
					const el = node as Element;
					if (el.getAttribute('contenteditable') === 'false' || el.classList.contains('katex')) {
						return 2; // FILTER_REJECT
					}
					if (el !== block.el && NESTED_BLOCK_TAGS.has(el.tagName)) {
						return 2; // FILTER_REJECT
					}
					if (el.tagName === 'BR') return 1; // FILTER_ACCEPT
					return 3; // FILTER_SKIP
				}
				return 1; // FILTER_ACCEPT
			},
		},
	);

	const pairs: Pair[] = [];
	let cursor = 0;
	let afterBr = false;
	let lastLink: Element | null = null;

	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node.nodeType === 1) {
			cursor = nextRowStart(block.lineStarts, cursor);
			afterBr = true;
			continue;
		}
		const text = node as Text;
		const link = text.parentElement?.closest('a') ?? null;
		if (lastLink && link !== lastLink) {
			cursor = skipLinkDestination(block.source, cursor);
		}
		lastLink = link;

		let startOffset = 0;
		// comrak emits a formatting newline right after `<br>` that is not a second source newline.
		if (afterBr && text.data.startsWith('\n')) {
			startOffset = 1;
			afterBr = false;
		} else if (text.data.length > 0) {
			afterBr = false;
		}

		for (let offset = startOffset; offset < text.data.length; offset++) {
			const found = seek(block.source, text.data[offset], cursor);
			pairs.push({ node: text, offset, source: found ?? cursor });
			if (found !== null) cursor = found + 1;
		}
	}
	return pairs;
}

function sourcePointOf(block: Block, index: number): SourcePoint {
	const clamped = Math.max(0, Math.min(block.source.length, index));
	let row = 0;
	while (row + 1 < block.lineStarts.length && block.lineStarts[row + 1] <= clamped) row++;
	const column = clamped - block.lineStarts[row] + 1 + (row === 0 ? block.skipped : 0);
	return { line: asRendererLine(block.line + row), column };
}

function domPointToSourcePoint(
	root: Element,
	node: Node,
	offset: number,
	edge: 'start' | 'end' | 'caret',
	readLine: SourceLineReader,
): SourcePoint | null {
	const block = blockContaining(root, node, readLine);
	if (!block) return null;
	const pairs = pairsOf(block);
	if (pairs.length === 0) return sourcePointOf(block, 0);

	if (edge === 'caret' && node.nodeType === 3 && offset > 0) {
		const prev = pairs.find((pair) => pair.node === node && pair.offset === offset - 1);
		if (prev) return sourcePointOf(block, prev.source + 1);
	}

	const probe = block.el.ownerDocument.createRange();
	probe.setStart(node, offset);

	if (edge === 'end') {
		let lastBefore: Pair | null = null;
		for (const pair of pairs) {
			if (probe.comparePoint(pair.node, pair.offset) < 0) lastBefore = pair;
			else break;
		}
		return sourcePointOf(block, lastBefore ? lastBefore.source + 1 : pairs[0].source);
	}

	const firstAtOrAfter = pairs.find((pair) => probe.comparePoint(pair.node, pair.offset) >= 0);
	return sourcePointOf(block, firstAtOrAfter ? firstAtOrAfter.source : block.source.length);
}

/** Converts a DOM range inside `root` into source coordinates. */
export function sourceRangeFromDomRange(
	root: Element,
	range: AbstractRange,
	readLine: SourceLineReader,
): { start: SourcePoint; end: SourcePoint } | null {
	if (range.collapsed) {
		const caret = domPointToSourcePoint(root, range.startContainer, range.startOffset, 'caret', readLine);
		return caret ? { start: caret, end: caret } : null;
	}
	const start = domPointToSourcePoint(root, range.startContainer, range.startOffset, 'start', readLine);
	const end = domPointToSourcePoint(root, range.endContainer, range.endOffset, 'end', readLine);
	return start && end ? { start, end } : null;
}

function sourcePointToBufferOffset(
	rawContent: string,
	lineStarts: readonly number[],
	coords: LineCoordinates,
	point: SourcePoint,
): number {
	const bufferLine = Math.max(1, Math.min(lineStarts.length, coords.toBufferLine(point.line)));
	const lineStart = lineStarts[bufferLine - 1];
	let lineEnd = bufferLine < lineStarts.length ? lineStarts[bufferLine] - 1 : rawContent.length;
	if (lineEnd > lineStart && rawContent.charCodeAt(lineEnd - 1) === 13) lineEnd--;
	return Math.min(lineEnd, lineStart + Math.max(0, point.column - 1));
}

function bufferOffsetToSourcePoint(
	lineStarts: readonly number[],
	coords: LineCoordinates,
	offset: number,
): SourcePoint {
	const clamped = Math.max(0, offset);
	let row = 0;
	while (row + 1 < lineStarts.length && lineStarts[row + 1] <= clamped) row++;
	const bufferLine = (row + 1) as BufferLine;
	return {
		line: coords.toRendererLine(bufferLine),
		column: Math.max(1, clamped - lineStarts[row] + 1),
	};
}

function stepBackwardOffset(text: string, offset: number, word: boolean): number {
	if (offset <= 0) return 0;
	if (!word) {
		const prev = text.charCodeAt(offset - 1);
		if (offset >= 2 && prev >= 0xdc00 && prev <= 0xdfff) {
			const lead = text.charCodeAt(offset - 2);
			if (lead >= 0xd800 && lead <= 0xdbff) return offset - 2;
		}
		return offset - 1;
	}
	let i = offset;
	while (i > 0 && /[\t ]/.test(text[i - 1])) i--;
	if (i > 0 && /[\p{L}\p{N}_]/u.test(text[i - 1])) {
		while (i > 0 && /[\p{L}\p{N}_]/u.test(text[i - 1])) i--;
	} else if (i > 0 && text[i - 1] !== '\n' && text[i - 1] !== '\r') {
		while (i > 0 && !/[\p{L}\p{N}_\s]/u.test(text[i - 1])) i--;
	} else if (i > 0) {
		i = stepBackwardOffset(text, i, false);
	}
	return i;
}

function stepForwardOffset(text: string, offset: number, word: boolean): number {
	if (offset >= text.length) return text.length;
	if (!word) {
		const cur = text.charCodeAt(offset);
		if (offset + 1 < text.length && cur >= 0xd800 && cur <= 0xdbff) {
			const trail = text.charCodeAt(offset + 1);
			if (trail >= 0xdc00 && trail <= 0xdfff) return offset + 2;
		}
		return offset + 1;
	}
	let i = offset;
	while (i < text.length && /[\t ]/.test(text[i])) i++;
	if (i < text.length && /[\p{L}\p{N}_]/u.test(text[i])) {
		while (i < text.length && /[\p{L}\p{N}_]/u.test(text[i])) i++;
	} else if (i < text.length && text[i] !== '\n' && text[i] !== '\r') {
		while (i < text.length && !/[\p{L}\p{N}_\s]/u.test(text[i])) i++;
	} else if (i < text.length) {
		i = stepForwardOffset(text, i, false);
	}
	return i;
}

function expandEmptyInlineMarkers(raw: string, start: number, end: number): [number, number] {
	let s = start;
	let e = end;
	let expanded = true;
	while (expanded) {
		expanded = false;
		for (const marker of INLINE_MARKERS) {
			const len = marker.length;
			if (s >= len && e + len <= raw.length && raw.slice(s - len, s) === marker && raw.slice(e, e + len) === marker) {
				s -= len;
				e += len;
				expanded = true;
				break;
			}
		}
	}
	return [s, e];
}

const BLOCK_PREFIX_RE = new RegExp(
	String.raw`^${LIST_MARKER_PREFIX}(?:#{1,6}[ \t]+|${LIST_MARKER}[ \t]+(?:${TASK_BOX}[ \t]+)?)`,
);

function isProtectedBlockPrefixOffset(line: string, columnOffset: number): boolean {
	const prefix = BLOCK_PREFIX_RE.exec(line);
	return prefix !== null && columnOffset <= prefix[0].length;
}

function textOffsetIn(root: Element, node: Node, offset: number): number {
	const probe = root.ownerDocument.createRange();
	probe.setStart(root, 0);
	probe.setEnd(node, offset);
	return probe.toString().length;
}

function isFullRootSelection(root: Element, range: AbstractRange): boolean {
	return (
		range.startContainer === root &&
		range.startOffset === 0 &&
		range.endContainer === root &&
		range.endOffset === root.childNodes.length &&
		root.childNodes.length > 0
	);
}

function computeCodeBlockEdit(
	preEl: Element,
	range: AbstractRange,
	rawContent: string,
	coords: LineCoordinates,
	intent: PreviewEditIntent,
): PreviewEditResult | null {
	const codeEl = preEl.querySelector('code');
	if (!codeEl) return null;
	const sourcepos = parseSourceposRange(preEl);
	if (!sourcepos) return null;

	const eol = detectEol(rawContent);
	const lines = rawContent.split(/\r?\n/);
	const openIdx = coords.toBufferLine(asRendererLine(sourcepos.line)) - 1;
	const closeIdx = coords.toBufferLine(asRendererLine(sourcepos.endLine)) - 1;
	const openMatch = /^([ \t]*(?:>[ \t]*)*)(`{3,}|~{3,})/.exec(lines[openIdx] ?? '');
	if (!openMatch) return null;

	const prefix = openMatch[1];
	const fenceChar = openMatch[2][0];
	const fenceLen = openMatch[2].length;
	const closingLine = lines[closeIdx] ?? '';
	const closeMatch = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})[ \t]*$/.exec(closingLine);
	const hasClosingFence = closeIdx > openIdx && closeMatch !== null && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen;

	const bodyStart = openIdx + 1;
	const bodyEnd = hasClosingFence ? closeIdx - 1 : closeIdx;
	const existingBodyLines =
		bodyStart <= bodyEnd
			? lines.slice(bodyStart, bodyEnd + 1).map((line) => (prefix && line.startsWith(prefix) ? line.slice(prefix.length) : line))
			: [];
	const codeBody = existingBodyLines.join('\n');

	let start = Math.min(codeBody.length, textOffsetIn(codeEl, range.startContainer, range.startOffset));
	let end = range.collapsed ? start : Math.min(codeBody.length, textOffsetIn(codeEl, range.endContainer, range.endOffset));
	if (start > end) [start, end] = [end, start];

	let insertText = '';
	if (intent.kind === 'insert') insertText = normalizeNewlines(intent.text);
	else if (intent.kind === 'newline') insertText = '\n';
	else if (intent.kind === 'delete' && start === end) {
		if (intent.direction === 'backward' || intent.direction === 'word-backward') {
			if (start === 0) return { kind: 'blocked' };
			start = stepBackwardOffset(codeBody, start, intent.direction === 'word-backward');
		} else if (intent.direction === 'forward' || intent.direction === 'word-forward') {
			if (end >= codeBody.length) return { kind: 'blocked' };
			end = stepForwardOffset(codeBody, end, intent.direction === 'word-forward');
		} else {
			return { kind: 'noop' };
		}
	}

	const nextBody = codeBody.slice(0, start) + insertText + codeBody.slice(end);
	if (nextBody === codeBody) return { kind: 'noop' };

	const nextBodyLines = nextBody === '' ? [] : nextBody.split('\n').map((line) => prefix + line);
	const oldLineCount = bodyStart <= bodyEnd ? bodyEnd - bodyStart + 1 : 0;
	const lineDelta = nextBodyLines.length - oldLineCount;
	const nextLines = [...lines.slice(0, bodyStart), ...nextBodyLines, ...lines.slice(bodyEnd + 1)];
	const nextRaw = nextLines.join(eol);

	return {
		kind: 'applied',
		nextRaw,
		needsRerender: intent.kind === 'newline' || lineDelta !== 0 || insertText.includes('\n'),
		caret: { kind: 'code', startLine: sourcepos.line, offset: start + insertText.length },
		editStartLine: sourcepos.endLine,
		lineDelta,
		codeBlockStartLine: sourcepos.line,
	};
}

/**
 * Computes the surgical Markdown buffer edit corresponding to a DOM edit inside
 * the live preview's `.markdown-blocks` container.
 */
export function computePreviewEdit(
	root: Element,
	range: AbstractRange,
	rawContent: string,
	coords: LineCoordinates,
	intent: PreviewEditIntent,
): PreviewEditResult {
	if (isInsideNonEditableWidget(range.startContainer, root) || isInsideNonEditableWidget(range.endContainer, root)) {
		return { kind: 'blocked' };
	}

	const startPre = elementOf(range.startContainer)?.closest('pre[data-sourcepos]');
	const endPre = elementOf(range.endContainer)?.closest('pre[data-sourcepos]');
	if (startPre && startPre === endPre && root.contains(startPre)) {
		const codeResult = computeCodeBlockEdit(startPre, range, rawContent, coords, intent);
		if (codeResult) return codeResult;
	}

	const eol = detectEol(rawContent);
	const lineStarts = buildLineStarts(rawContent);
	const bufferLines = rawContent.split(/\r?\n/);
	const readLine: SourceLineReader = (line) => bufferLines[coords.toBufferLine(asRendererLine(line)) - 1];

	let startOffset: number;
	let endOffset: number;
	let isFullReplace = false;

	const bodyStart = coords.frontMatterLines > 0 ? (lineStarts[coords.frontMatterLines] ?? rawContent.length) : 0;
	const hasBlocks = root.querySelector('[data-sourcepos]') !== null;

	if (isFullRootSelection(root, range) || !hasBlocks) {
		isFullReplace = true;
		startOffset = bodyStart;
		endOffset = rawContent.length;
	} else if (range.startContainer === root && range.endContainer === root) {
		startOffset = range.startOffset === 0 ? bodyStart : rawContent.length;
		endOffset = range.endOffset === 0 ? bodyStart : rawContent.length;
		if (startOffset > endOffset) [startOffset, endOffset] = [endOffset, startOffset];
	} else {
		const sourceRange = sourceRangeFromDomRange(root, range, readLine);
		if (!sourceRange) return { kind: 'blocked' };
		startOffset = sourcePointToBufferOffset(rawContent, lineStarts, coords, sourceRange.start);
		endOffset = sourcePointToBufferOffset(rawContent, lineStarts, coords, sourceRange.end);
		if (startOffset > endOffset) [startOffset, endOffset] = [endOffset, startOffset];
	}

	let insertText = '';
	if (intent.kind === 'insert') insertText = toDocumentEol(intent.text, eol);
	else if (intent.kind === 'newline') insertText = eol;
	else if (intent.kind === 'delete' && startOffset === endOffset) {
		const lineIdx = bufferOffsetToSourcePoint(lineStarts, coords, startOffset);
		const bufLine = coords.toBufferLine(lineIdx.line);
		const lineText = bufferLines[bufLine - 1] ?? '';
		if (intent.direction === 'backward' || intent.direction === 'word-backward') {
			if (startOffset === 0 || (isProtectedBlockPrefixOffset(lineText, lineIdx.column - 1) && lineIdx.column > 1)) {
				return { kind: 'blocked' };
			}
			const bodyStart = coords.frontMatterLines > 0 ? (lineStarts[coords.frontMatterLines] ?? 0) : 0;
			if (startOffset <= bodyStart) return { kind: 'blocked' };
			startOffset = stepBackwardOffset(rawContent, startOffset, intent.direction === 'word-backward');
			if (startOffset < bodyStart) startOffset = bodyStart;
		} else if (intent.direction === 'forward' || intent.direction === 'word-forward') {
			if (endOffset >= rawContent.length) return { kind: 'blocked' };
			endOffset = stepForwardOffset(rawContent, endOffset, intent.direction === 'word-forward');
		} else {
			return { kind: 'noop' };
		}
	}

	let unwrappedMarker = false;
	if (intent.kind === 'delete' && !isFullReplace && startOffset < endOffset) {
		const [expandedStart, expandedEnd] = expandEmptyInlineMarkers(rawContent, startOffset, endOffset);
		if (expandedStart !== startOffset || expandedEnd !== endOffset) {
			startOffset = expandedStart;
			endOffset = expandedEnd;
			unwrappedMarker = true;
		}
	}

	const nextRaw = rawContent.slice(0, startOffset) + insertText + rawContent.slice(endOffset);
	if (nextRaw === rawContent) return { kind: 'noop' };

	const removedSegment = rawContent.slice(startOffset, endOffset);
	const removedLines = normalizeNewlines(removedSegment).split('\n').length - 1;
	const addedLines = normalizeNewlines(insertText).split('\n').length - 1;
	const lineDelta = addedLines - removedLines;

	const nextLineStarts = buildLineStarts(nextRaw);
	const editStartPoint = bufferOffsetToSourcePoint(lineStarts, coords, startOffset);
	const afterCaretPoint = bufferOffsetToSourcePoint(nextLineStarts, coords, startOffset + insertText.length);
	if (afterCaretPoint.line < 1) afterCaretPoint.line = asRendererLine(1);

	const crossedBlocks =
		!isFullReplace &&
		elementOf(range.startContainer)?.closest('[data-sourcepos]') !==
			elementOf(range.endContainer)?.closest('[data-sourcepos]') &&
		removedLines > 0;

	return {
		kind: 'applied',
		nextRaw,
		needsRerender:
			isFullReplace ||
			intent.kind === 'newline' ||
			lineDelta !== 0 ||
			insertText.includes('\n') ||
			removedSegment.includes('\n') ||
			unwrappedMarker ||
			crossedBlocks,
		caret: { kind: 'source', point: afterCaretPoint },
		editStartLine: editStartPoint.line,
		lineDelta,
	};
}

/** Places the browser caret back inside `root` after a re-render. */
export function restorePreviewCaret(root: HTMLElement, caret: PreviewCaret, readLine: SourceLineReader): void {
	const selection = root.ownerDocument.defaultView?.getSelection();
	if (!selection) return;

	if (caret.kind === 'code') {
		const pre = root.querySelector(`pre[data-sourcepos^="${caret.startLine}:"]`);
		const shell = pre?.closest('.code-block-shell');
		const code = pre?.querySelector('code');
		if (!code || shell?.classList.contains('is-collapsed')) {
			root.focus({ preventScroll: true });
			return;
		}
		const walker = root.ownerDocument.createTreeWalker(code, 4 /* NodeFilter.SHOW_TEXT */);
		let remaining = caret.offset;
		let lastText: Text | null = null;
		for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
			lastText = node;
			if (remaining <= node.data.length) {
				const r = root.ownerDocument.createRange();
				r.setStart(node, remaining);
				r.collapse(true);
				root.focus({ preventScroll: true });
				selection.removeAllRanges();
				selection.addRange(r);
				return;
			}
			remaining -= node.data.length;
		}
		const r = root.ownerDocument.createRange();
		if (lastText) r.setStart(lastText, lastText.data.length);
		else r.setStart(code, 0);
		r.collapse(true);
		root.focus({ preventScroll: true });
		selection.removeAllRanges();
		selection.addRange(r);
		return;
	}

	const point = pointAtSource(root, caret.point, readLine);
	root.focus({ preventScroll: true });
	if (!point) {
		if (root.childNodes.length === 0) {
			const r = root.ownerDocument.createRange();
			r.setStart(root, 0);
			r.collapse(true);
			selection.removeAllRanges();
			selection.addRange(r);
		}
		return;
	}
	const r = root.ownerDocument.createRange();
	try {
		r.setStart(point.node, point.offset);
		r.collapse(true);
		root.focus({ preventScroll: true });
		selection.removeAllRanges();
		selection.addRange(r);
	} catch {
		// Node offset may have shifted if an async enrichment replaced the node.
	}
}

/** Convenience wrapper for callers working against a specific raw snapshot (e.g., IME composition). */
export function computeRawPreviewEdit(
	root: Element,
	range: AbstractRange,
	rawContent: string,
	intent: PreviewEditIntent,
): PreviewEditResult {
	return computePreviewEdit(root, range, rawContent, lineCoordinates(rawContent), intent);
}

/** Restores the caret against `rawContent` without requiring the caller to derive coordinates separately. */
export function restoreCaretForRaw(root: HTMLElement, caret: PreviewCaret, rawContent: string): void {
	const lines = rawContent.split('\n');
	const coords = lineCoordinates(rawContent);
	const readLine: SourceLineReader = (line) => lines[coords.toBufferLine(asRendererLine(line)) - 1];
	restorePreviewCaret(root, caret, readLine);
}

/** Inserts plain text into a DOM range without re-firing `beforeinput`. */
export function applySingleLineDomInsert(range: Range, text: string): void {
	range.deleteContents();
	const textNode = range.startContainer.ownerDocument!.createTextNode(text);
	range.insertNode(textNode);
	range.setStart(textNode, text.length);
	range.collapse(true);
	const selection = range.startContainer.ownerDocument?.defaultView?.getSelection();
	if (selection) {
		selection.removeAllRanges();
		selection.addRange(range);
	}
}

/** Deletes a DOM range without re-firing `beforeinput`. */
export function applySingleLineDomDelete(range: Range): void {
	range.deleteContents();
	range.collapse(true);
	const selection = range.startContainer.ownerDocument?.defaultView?.getSelection();
	if (selection) {
		selection.removeAllRanges();
		selection.addRange(range);
	}
}

/** First Ctrl+A inside a code block selects that code block; pressing it again selects the whole document. */
export function selectAllTarget(target: EventTarget | null, previewBlocks: HTMLElement): Element {
	const el = target instanceof Element ? target : null;
	const code = el?.closest('pre > code');
	if (code && previewBlocks.contains(code)) {
		const selection = previewBlocks.ownerDocument.defaultView?.getSelection();
		if (selection && selection.rangeCount > 0) {
			const range = selection.getRangeAt(0);
			const fullText = code.textContent ?? '';
			if (range.toString().length < fullText.length) return code;
		} else {
			return code;
		}
	}
	return previewBlocks;
}

export type PreviewUndoEntry = { raw: string; caret: PreviewCaret | null };

type TabUndoState = {
	undo: PreviewUndoEntry[];
	redo: PreviewUndoEntry[];
	lastRaw: string;
	lastTimestamp: number;
	lastCoalesced: boolean;
};

/** Per-tab undo/redo history for inline preview edits. */
export class PreviewUndoHistory {
	#tabs = new Map<string, TabUndoState>();

	#ensure(tabId: string, currentRaw: string): TabUndoState {
		let state = this.#tabs.get(tabId);
		if (!state || state.lastRaw !== currentRaw) {
			state = { undo: [], redo: [], lastRaw: currentRaw, lastTimestamp: 0, lastCoalesced: false };
			this.#tabs.set(tabId, state);
		}
		return state;
	}

	record(
		tabId: string,
		beforeRaw: string,
		afterRaw: string,
		beforeCaret: PreviewCaret | null,
		coalesce: boolean,
		now = Date.now(),
	): void {
		const state = this.#ensure(tabId, beforeRaw);
		const shouldMerge =
			coalesce && state.lastCoalesced && state.undo.length > 0 && now - state.lastTimestamp < COALESCE_MS;
		if (!shouldMerge) {
			state.undo.push({ raw: beforeRaw, caret: beforeCaret });
			if (state.undo.length > MAX_UNDO_ENTRIES) state.undo.shift();
		}
		state.redo = [];
		state.lastRaw = afterRaw;
		state.lastTimestamp = now;
		state.lastCoalesced = coalesce;
	}

	canUndo(tabId: string, currentRaw: string): boolean {
		const state = this.#tabs.get(tabId);
		return !!state && state.lastRaw === currentRaw && state.undo.length > 0;
	}

	canRedo(tabId: string, currentRaw: string): boolean {
		const state = this.#tabs.get(tabId);
		return !!state && state.lastRaw === currentRaw && state.redo.length > 0;
	}

	undo(tabId: string, currentRaw: string, currentCaret: PreviewCaret | null): PreviewUndoEntry | null {
		const state = this.#tabs.get(tabId);
		if (!state || state.lastRaw !== currentRaw || state.undo.length === 0) return null;
		const entry = state.undo.pop()!;
		state.redo.push({ raw: currentRaw, caret: currentCaret });
		state.lastRaw = entry.raw;
		state.lastCoalesced = false;
		return entry;
	}

	redo(tabId: string, currentRaw: string, currentCaret: PreviewCaret | null): PreviewUndoEntry | null {
		const state = this.#tabs.get(tabId);
		if (!state || state.lastRaw !== currentRaw || state.redo.length === 0) return null;
		const entry = state.redo.pop()!;
		state.undo.push({ raw: currentRaw, caret: currentCaret });
		state.lastRaw = entry.raw;
		state.lastCoalesced = false;
		return entry;
	}
}

/** Recognises undo/redo chords in preview mode across keyboard layouts while leaving inputs and Monaco untouched. */
export function previewHistoryAction(
	e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'key' | 'code' | 'target'>,
): 'undo' | 'redo' | null {
	if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
	const target = e.target as Element | null;
	if (target?.closest?.('input, textarea, select, .editor-container, .find-bar, .frontmatter-panel')) return null;
	const key = e.key.toLowerCase();
	if (key === 'z' || e.code === 'KeyZ') return e.shiftKey ? 'redo' : 'undo';
	if (!e.shiftKey && (key === 'y' || e.code === 'KeyY')) return 'redo';
	return null;
}