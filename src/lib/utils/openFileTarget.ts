import type { TranslationKey } from './i18n.js';

/**
 * Which window a file opened from outside the app lands in, when more than
 * one is open (#1029).
 *
 * Rust always picks: the focused window, else the one focused last
 * (`delivery_label` in window_runtime.rs). That is still the answer for
 * `lastWindow`, and still the window that receives the file for `ask` — it
 * is the one the picker opens in, and the one it offers first, so Enter
 * keeps the old behaviour at the cost of a keystroke. `newWindow` opens a
 * window for the files, unless the window Rust picked has nothing open.
 *
 * Only files that arrive from outside go through this: a double-click in
 * Explorer or Finder, "Open with", the command line of a second launch, and
 * macOS's open event. Opening a file from inside a window already says which
 * window it is for.
 */
export type OpenFileTarget = 'lastWindow' | 'newWindow' | 'ask';

export const OPEN_FILE_TARGET_OPTIONS: readonly { value: OpenFileTarget; labelKey: TranslationKey }[] = [
	{ value: 'lastWindow', labelKey: 'settings.openFileTargetLastWindow' },
	{ value: 'newWindow', labelKey: 'menu.newWindow' },
	{ value: 'ask', labelKey: 'settings.openFileTargetAsk' },
];

export const DEFAULT_OPEN_FILE_TARGET: OpenFileTarget = 'lastWindow';

export function isOpenFileTarget(value: unknown): value is OpenFileTarget {
	return OPEN_FILE_TARGET_OPTIONS.some((option) => option.value === value);
}
