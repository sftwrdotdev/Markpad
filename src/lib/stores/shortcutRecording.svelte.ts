/**
 * Whether Settings → Shortcuts is waiting for the user to press a chord.
 *
 * While it is, the keystroke belongs to the recorder: the document keymap
 * dispatches nothing and the macOS menu drops its accelerators, or pressing
 * ⌘O to record it would open a file instead.
 */
export const shortcutRecording = $state({ active: false });
