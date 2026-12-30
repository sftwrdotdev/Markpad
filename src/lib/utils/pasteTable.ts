import type { editor } from 'monaco-editor';
import { formatTable } from './tableEditing.js';

// A template keeps clipboard markup inert, including images. Only text leaves it.
function htmlRows(html: string): string[][] | null {
	const template = document.createElement('template');
	template.innerHTML = html;
	const tables = template.content.querySelectorAll('table');
	if (!tables.length) return null;
	const table = tables[0];
	if (tables.length !== 1 || !table.rows || table.rows.length > 10_000) return [];
	if (table.querySelector('[colspan]:not([colspan="1"]), [rowspan]:not([rowspan="1"])')) return [];
	for (const node of table.querySelectorAll('script, style, noscript')) node.remove();
	// Whitespace in the HTML source is not a line break inside a cell.
	const nodes = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
	while (nodes.nextNode()) {
		const text = nodes.currentNode as Text;
		text.data = text.data.replace(/[\t\r\n ]+/g, ' ');
	}
	for (const br of table.querySelectorAll('br')) br.replaceWith('\n');
	for (const block of table.querySelectorAll('p, div')) block.append('\n');
	return Array.from(table.rows, row => Array.from(row.cells, cell => (cell.textContent ?? '').replace(/ ?\n ?/g, '\n')));
}

// Spreadsheets quote cells containing tabs or newlines and double embedded quotes.
function tsvRows(text: string): string[][] | null {
	if (!text.includes('\t')) return null;
	const field = /(?:"((?:[^"]|"")*)"|([^"\t\r\n][^\t\r\n]*|))(\t|\r\n?|\n|$)/y;
	const rows: string[][] = [];
	let row: string[] = [];
	for (;;) {
		const match = field.exec(text);
		if (!match) return null;
		if (row.length >= 1_000 || rows.length >= 10_000) return null;
		row.push(match[2] ?? match[1].replaceAll('""', '"'));
		if (match[3] === '\t') continue;
		rows.push(row);
		if (field.lastIndex === text.length) return rows;
		row = [];
	}
}

export function clipboardTable(html: string, text: string): string | null {
	const fromHtml = html ? htmlRows(html) : null;
	const rows = fromHtml ?? tsvRows(text);
	const columns = rows?.[0]?.length;
	if (!rows || !columns || columns > 1_000 || (!fromHtml && columns < 2)) return null;
	// A long cell pads every other row. Bound the expanded table before formatting.
	const widths = Array<number>(columns).fill(3);
	for (const row of rows) {
		if (row.length !== columns) return null;
		for (const [index, value] of row.entries()) {
			const cell = value.trim().replace(/[\\|<>&[\]*_`~$+=]/g, '\\$&').replace(/\r\n?|\n/g, '<br>').replaceAll('\t', ' ');
			row[index] = cell;
			widths[index] = Math.max(widths[index], cell.length * 2);
		}
	}
	if (widths.reduce((sum, width) => sum + width + 3, 1) * (rows.length + 1) > 2_000_000) return null;
	return formatTable({
		startLine: 1, endLine: rows.length + 1, prefix: '', rows, alignments: Array(columns).fill('none'),
	}).join('\n');
}

export function createTablePaste(read: () => Promise<[string, string]>, failed: () => void) {
	let generation = 0;
	return async (editor: editor.ICodeEditor) => {
		editor.focus();
		const model = editor.getModel();
		const selection = editor.getSelection();
		if (!model || !selection || editor.getSelections()?.length !== 1 || editor.getRawOptions().readOnly) return;
		const version = model.getVersionId();
		const id = ++generation;
		const cancel = editor.onDidChangeModel(() => generation++);
		const data = await read().catch(() => null);
		cancel.dispose();
		const current = editor.getSelection();
		if (!current || id !== generation || editor.getModel() !== model || model.getVersionId() !== version ||
			editor.getRawOptions().readOnly || editor.getSelections()?.length !== 1 ||
			!selection.equalsSelection(current)) return;

		const table = data && clipboardTable(...data);
		if (!table) return failed();
		// A neighbouring row would merge the new table into the previous one.
		const { startLineNumber: start, endLineNumber: end } = selection;
		const before = selection.startColumn > 1 ? '\n\n'
			: start > 1 && model.getLineContent(start - 1).trim() ? '\n' : '';
		const after = selection.endColumn < model.getLineMaxColumn(end) ? '\n\n'
			: end < model.getLineCount() && model.getLineContent(end + 1).trim() ? '\n' : '';
		editor.pushUndoStop();
		editor.executeEdits('paste-table', [{ range: selection, text: before + table + after, forceMoveMarkers: true }]);
		editor.pushUndoStop();
	};
}
