import { untrack } from 'svelte';
import { documentCounts, type DocumentCounts } from './wordCount.js';

/** The pause in typing the count waits for, the same as the editor's. */
export const PREVIEW_COUNT_DELAY_MS = 300;

/**
 * Keeps the preview's word and character count, published in `current`.
 * Call during component init.
 *
 * `countWords` is several full-text regex passes, ~400 ms on a 1 MB document,
 * and in split view the source changes on every keystroke. So an edit to the
 * counted document is counted after a pause, as the editor's status bar does.
 * Showing the count, or switching to another document, counts at once, so the
 * bar never shows a number for a document that is not on screen.
 */
export function followPreviewCounts(
	getSource: () => string,
	getDocument: () => string | null,
	isShown: () => boolean,
): { readonly current: DocumentCounts | null } {
	let counts = $state<DocumentCounts | null>(null);
	let countedDocument: string | null | undefined;

	$effect(() => {
		if (!isShown()) {
			counts = null;
			countedDocument = undefined;
			return;
		}
		const source = getSource();
		const document = getDocument();
		const count = () => {
			counts = documentCounts(source);
			countedDocument = document;
		};
		if (untrack(() => counts) === null || document !== countedDocument) {
			count();
			return;
		}
		const timer = setTimeout(count, PREVIEW_COUNT_DELAY_MS);
		return () => clearTimeout(timer);
	});

	return {
		get current() {
			return counts;
		},
	};
}
