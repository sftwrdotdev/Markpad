/**
 * Chords as the shortcut registry spells them (`Mod+Shift+K`, `Ctrl+Tab`,
 * `Alt+Left`, `F5`), and the two questions a user-recorded chord has to
 * answer: which chord did this keystroke press, and does it press this one.
 *
 * `Mod` is Cmd on macOS and Ctrl elsewhere. A literal `Ctrl` is the Control key
 * on every platform, which on macOS is a different key from `Mod`.
 */

export type ChordPlatform = 'macos' | 'windows' | 'linux';

type ChordParts = { mod: boolean; ctrl: boolean; alt: boolean; shift: boolean; key: string };

export type ChordKeystroke = {
	readonly key: string;
	readonly code: string;
	readonly ctrlKey: boolean;
	readonly metaKey: boolean;
	readonly shiftKey: boolean;
	readonly altKey: boolean;
	readonly getModifierState?: (key: string) => boolean;
};

/** Keys named by `e.code` that a chord spells with a word, in the registry's spelling. */
const NAMED_KEYS: Readonly<Record<string, string>> = {
	Tab: 'Tab',
	Enter: 'Enter',
	NumpadEnter: 'Enter',
	Backspace: 'Backspace',
	Delete: 'Delete',
	Space: 'Space',
	ArrowLeft: 'Left',
	ArrowRight: 'Right',
	ArrowUp: 'Up',
	ArrowDown: 'Down',
	PageUp: 'PageUp',
	PageDown: 'PageDown',
	Home: 'Home',
	End: 'End',
	Insert: 'Insert',
};

/** The unshifted US character on each punctuation key. */
const PUNCTUATION: Readonly<Record<string, string>> = {
	Comma: ',',
	Period: '.',
	Minus: '-',
	Equal: '=',
	Slash: '/',
	Backslash: '\\',
	IntlBackslash: '\\',
	Semicolon: ';',
	Quote: "'",
	Backquote: '`',
	BracketLeft: '[',
	BracketRight: ']',
};

const MODIFIER_CODES = /^(?:Shift|Control|Alt|Meta|OS)(?:Left|Right)?$/;

function parseChord(chord: string): ChordParts {
	// The key is the last token, and may itself be `+`-free punctuation only:
	// the registry never binds `+`, it binds `=`.
	const tokens = chord.split('+');
	const key = tokens.pop() ?? '';
	return {
		mod: tokens.includes('Mod'),
		ctrl: tokens.includes('Ctrl'),
		alt: tokens.includes('Alt'),
		shift: tokens.includes('Shift'),
		key: key.length === 1 ? key.toUpperCase() : key,
	};
}

function formatParts(parts: ChordParts): string {
	return [parts.mod && 'Mod', parts.ctrl && 'Ctrl', parts.alt && 'Alt', parts.shift && 'Shift', parts.key]
		.filter(Boolean)
		.join('+');
}

/**
 * Whether `chord` is spelled the way the registry spells one: modifiers from
 * Mod, Ctrl, Alt and Shift, each once, then one key that is not a modifier.
 * What a settings file is checked against before its chords reach a menu.
 */
export function isChord(chord: string): boolean {
	const tokens = chord.split('+');
	const key = tokens.pop() ?? '';
	const modifiers = ['Mod', 'Ctrl', 'Alt', 'Shift'];
	if (!key || modifiers.includes(key)) return false;
	return tokens.every((token) => modifiers.includes(token)) && new Set(tokens).size === tokens.length;
}

/**
 * The same chord with its modifiers in the registry's order: Mod, Ctrl, Alt,
 * Shift. Given a platform other than macOS, a literal Ctrl becomes Mod, since
 * there they are the same key.
 */
export function normalizeChord(chord: string, platform?: ChordPlatform): string {
	const parts = parseChord(chord);
	if (platform && platform !== 'macos' && parts.ctrl) {
		parts.mod = true;
		parts.ctrl = false;
	}
	return formatParts(parts);
}

/**
 * The key part of a keystroke. A Latin letter is the letter the layout typed,
 * so AZERTY's W is W. Anything else is read by position, so a Russian layout
 * records the US letter of the key and Shift+. records `.` rather than `>`.
 */
function keyOf(e: ChordKeystroke): string | null {
	if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase();
	const letterOrDigit = /^(?:Key([A-Z])|Digit([0-9])|Numpad([0-9]))$/.exec(e.code);
	if (letterOrDigit) return letterOrDigit[1] ?? letterOrDigit[2] ?? letterOrDigit[3];
	if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(e.code)) return e.code;
	return PUNCTUATION[e.code] ?? NAMED_KEYS[e.code] ?? null;
}

/**
 * The chord this keystroke pressed, or null for one that is not a chord a
 * shortcut can be: a modifier on its own, AltGr typing a character, the
 * Windows key, or a plain or Shift-only key other than a function key, which
 * would take a character away from typing.
 */
export function chordOfKeystroke(e: ChordKeystroke, platform: ChordPlatform): string | null {
	if (MODIFIER_CODES.test(e.code) || ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return null;
	if (e.ctrlKey && e.getModifierState?.('AltGraph') === true) return null;
	const mac = platform === 'macos';
	if (!mac && e.metaKey) return null;

	const key = keyOf(e);
	if (!key) return null;
	const parts: ChordParts = {
		mod: mac ? e.metaKey : e.ctrlKey,
		ctrl: mac && e.ctrlKey,
		alt: e.altKey,
		shift: e.shiftKey,
		key,
	};
	if (!parts.mod && !parts.ctrl && !parts.alt && !/^F\d+$/.test(key)) return null;
	return formatParts(parts);
}

/**
 * A keystroke that presses `chord` on a US layout: what the built-in keymap
 * is asked about when the user pressed a chord they recorded for that row, so
 * every condition the keymap puts on the row (editor focus, split view, a
 * text field under the caret) still applies to the recorded chord.
 */
export function keystrokeOfChord(chord: string, platform: ChordPlatform): ChordKeystroke {
	const parts = parseChord(chord);
	const mac = platform === 'macos';
	let key: string;
	let code: string;
	if (/^[A-Z]$/.test(parts.key)) {
		key = parts.shift ? parts.key : parts.key.toLowerCase();
		code = `Key${parts.key}`;
	} else if (/^[0-9]$/.test(parts.key)) {
		key = parts.key;
		code = `Digit${parts.key}`;
	} else {
		const punctuation = Object.entries(PUNCTUATION).find(([, char]) => char === parts.key)?.[0];
		const named = Object.entries(NAMED_KEYS).find(([, name]) => name === parts.key)?.[0];
		code = punctuation ?? named ?? parts.key;
		key = punctuation ? parts.key : named ?? parts.key;
		if (named?.startsWith('Arrow')) key = named;
	}
	return {
		key,
		code,
		metaKey: mac && parts.mod,
		ctrlKey: mac ? parts.ctrl : parts.mod || parts.ctrl,
		altKey: parts.alt,
		shiftKey: parts.shift,
		getModifierState: () => false,
	};
}

/** Does this keystroke press `chord`? */
export function keystrokeMatches(e: ChordKeystroke, chord: string, platform: ChordPlatform): boolean {
	return chordOfKeystroke(e, platform) === normalizeChord(chord, platform);
}

/** The pieces of Monaco's keybinding encoding this module uses. */
export type MonacoKeyEncoding = {
	KeyMod: { CtrlCmd: number; Shift: number; Alt: number; WinCtrl: number };
	KeyCode: Readonly<Record<string, number | string>>;
};

const MONACO_PUNCTUATION: Readonly<Record<string, string>> = {
	',': 'Comma',
	'.': 'Period',
	'-': 'Minus',
	'=': 'Equal',
	'/': 'Slash',
	'\\': 'Backslash',
	';': 'Semicolon',
	"'": 'Quote',
	'`': 'Backquote',
	'[': 'BracketLeft',
	']': 'BracketRight',
};

const MONACO_NAMED: Readonly<Record<string, string>> = {
	Left: 'LeftArrow',
	Right: 'RightArrow',
	Up: 'UpArrow',
	Down: 'DownArrow',
	Delete: 'Delete',
	Insert: 'Insert',
};

/**
 * The chord as a Monaco keybinding, or null for a key Monaco has no code for.
 * Monaco's `CtrlCmd` is `Mod`, and `WinCtrl` is the Control key on macOS; on
 * Windows and Linux a literal `Ctrl` is `CtrlCmd` too.
 */
export function monacoKeybindingOf(chord: string, monaco: MonacoKeyEncoding, platform: ChordPlatform): number | null {
	const parts = parseChord(chord);
	const name = /^[A-Z]$/.test(parts.key)
		? `Key${parts.key}`
		: /^[0-9]$/.test(parts.key)
			? `Digit${parts.key}`
			: (MONACO_PUNCTUATION[parts.key] ?? MONACO_NAMED[parts.key] ?? parts.key);
	const keyCode = monaco.KeyCode[name];
	if (typeof keyCode !== 'number') return null;

	let binding = keyCode;
	if (parts.mod || (parts.ctrl && platform !== 'macos')) binding |= monaco.KeyMod.CtrlCmd;
	if (parts.ctrl && platform === 'macos') binding |= monaco.KeyMod.WinCtrl;
	if (parts.alt) binding |= monaco.KeyMod.Alt;
	if (parts.shift) binding |= monaco.KeyMod.Shift;
	return binding;
}
