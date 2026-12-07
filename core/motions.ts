/**
 * Vim motions as pure functions.
 *
 * Each motion gets the buffer, the cursor and a count and returns where the
 * cursor lands, plus how an operator should treat the range:
 *   linewise   whole lines (j, k, G, gg, ...)
 *   inclusive  the target character is part of the range (e, $, f, %, ...)
 * Returning undefined means the motion failed (Vim would beep).
 */

import {
	charAt,
	charClass,
	firstNonBlank,
	isBlank,
	lineAt,
	type Lines,
	nextPos,
	type Pos,
	prevPos,
} from "./text.ts";

export interface MotionResult {
	pos: Pos;
	linewise?: boolean;
	inclusive?: boolean;
	/** Column to remember for later j/k (Infinity sticks to line end). */
	desiredCol?: number;
}

export interface FindState {
	char: string;
	/** f, F, t or T */
	kind: string;
}

export interface SearchState {
	pattern: string;
	forward: boolean;
}

export interface MotionEnv {
	desiredCol: number;
	lastFind?: FindState;
	lastSearch?: SearchState;
	/** Set by the operator code; changes w/W at line ends and cw. */
	operator?: string;
}

export interface MotionArgs {
	lines: Lines;
	cursor: Pos;
	count: number;
	/** True when the user typed a count (G and gg treat it as a line number). */
	hasCount: boolean;
	env: MotionEnv;
	/** Character argument for f/F/t/T. */
	char?: string;
}

export type MotionFn = (args: MotionArgs) => MotionResult | undefined;

function repeat(count: number, start: Pos, step: (pos: Pos) => Pos | undefined): Pos | undefined {
	let pos: Pos | undefined = start;
	for (let i = 0; i < count && pos; i++) pos = step(pos);
	return pos;
}

// ------------------------------------------------------------- word motions

function isEmptyLine(lines: Lines, pos: Pos): boolean {
	return lineAt(lines, pos.line).length === 0;
}

/** Start of the next word. Empty lines count as words. */
function wordForward(lines: Lines, start: Pos, big: boolean): Pos | undefined {
	let pos = start;
	const cls = charClass(charAt(lines, pos), big);
	if (cls !== 0) {
		let next = nextPos(lines, pos);
		while (next && charAt(lines, next) !== "\n" && charClass(charAt(lines, next), big) === cls) next = nextPos(lines, next);
		if (!next) return endOfBuffer(lines);
		pos = next;
	}
	while (isBlank(charAt(lines, pos))) {
		if (isEmptyLine(lines, pos) && pos.line !== start.line) return pos;
		const next = nextPos(lines, pos);
		if (!next) return endOfBuffer(lines);
		pos = next;
	}
	return pos;
}

/** End of the current or next word. */
function wordEnd(lines: Lines, start: Pos, big: boolean): Pos | undefined {
	let pos = nextPos(lines, start);
	while (pos && isBlank(charAt(lines, pos))) pos = nextPos(lines, pos);
	if (!pos) return undefined;
	const cls = charClass(charAt(lines, pos), big);
	let next = nextPos(lines, pos);
	while (next && charAt(lines, next) !== "\n" && charClass(charAt(lines, next), big) === cls) {
		pos = next;
		next = nextPos(lines, pos);
	}
	return pos;
}

/** Start of the current or previous word. */
function wordBackward(lines: Lines, start: Pos, big: boolean): Pos | undefined {
	let pos = prevPos(lines, start);
	while (pos && isBlank(charAt(lines, pos))) {
		if (isEmptyLine(lines, pos)) return pos;
		pos = prevPos(lines, pos);
	}
	if (!pos) return { line: 0, col: 0 };
	const cls = charClass(charAt(lines, pos), big);
	let prev = prevPos(lines, pos);
	while (prev && charAt(lines, prev) !== "\n" && charClass(charAt(lines, prev), big) === cls) {
		pos = prev;
		prev = prevPos(lines, pos);
	}
	return pos;
}

/** End of the previous word (ge). */
function wordEndBackward(lines: Lines, start: Pos, big: boolean): Pos | undefined {
	let pos: Pos | undefined = start;
	const cls = charClass(charAt(lines, pos), big);
	if (cls !== 0) {
		while (pos && charAt(lines, pos) !== "\n" && charClass(charAt(lines, pos), big) === cls) pos = prevPos(lines, pos);
	}
	while (pos && isBlank(charAt(lines, pos))) {
		if (isEmptyLine(lines, pos) && pos.line !== start.line) return pos;
		pos = prevPos(lines, pos);
	}
	return pos ?? { line: 0, col: 0 };
}

function endOfBuffer(lines: Lines): Pos {
	const line = lines.length - 1;
	return { line, col: lineAt(lines, line).length };
}

/**
 * w/W as an operator target: never swallow the line break after the last
 * word on a line (Vim: "dw" on the last word deletes to end of line only).
 */
function wordMotion(big: boolean): MotionFn {
	return ({ lines, cursor, count, env }) => {
		// "cw" on a non-blank behaves like "ce".
		if (env.operator === "c" && !isBlank(charAt(lines, cursor))) {
			// First step ends the word under the cursor, even when already on its last char.
			const cls = charClass(charAt(lines, cursor), big);
			let pos: Pos | undefined = cursor;
			let next = nextPos(lines, pos);
			while (next && charAt(lines, next) !== "\n" && charClass(charAt(lines, next), big) === cls) {
				pos = next;
				next = nextPos(lines, pos);
			}
			pos = repeat(count - 1, pos, (p) => wordEnd(lines, p, big));
			return pos ? { pos, inclusive: true } : undefined;
		}
		let pos = repeat(count, cursor, (p) => wordForward(lines, p, big));
		if (!pos) return undefined;
		if (env.operator && pos.line > cursor.line) {
			// Stop at the end of the last line that had a word in it.
			let line = pos.line - 1;
			while (line > cursor.line && lineAt(lines, line).trim() === "") line--;
			pos = { line, col: lineAt(lines, line).length };
		}
		return { pos };
	};
}

// --------------------------------------------------------- line positions

const verticalMotion =
	(direction: 1 | -1): MotionFn =>
	({ lines, cursor, count, env }) => {
		const line = cursor.line + direction * count;
		if (line < 0 || line >= lines.length) return undefined;
		const length = lineAt(lines, line).length;
		return { pos: { line, col: Math.min(env.desiredCol, Math.max(0, length - 1)) }, linewise: true, desiredCol: env.desiredCol };
	};

const toLine =
	(defaultLine: (lines: Lines) => number): MotionFn =>
	({ lines, count, hasCount }) => {
		const line = Math.max(0, Math.min(lines.length - 1, hasCount ? count - 1 : defaultLine(lines)));
		return { pos: { line, col: firstNonBlank(lineAt(lines, line)) }, linewise: true };
	};

/** _ + - : first non-blank of a line relative to the cursor. */
const relativeLine =
	(offset: (count: number) => number): MotionFn =>
	({ lines, cursor, count }) => {
		const line = cursor.line + offset(count);
		if (line < 0 || line >= lines.length) return undefined;
		return { pos: { line, col: firstNonBlank(lineAt(lines, line)) }, linewise: true };
	};

// --------------------------------------------------------- find in line

function findInLine(lines: Lines, cursor: Pos, count: number, kind: string, char: string, repeating = false): Pos | undefined {
	const text = lineAt(lines, cursor.line);
	const forward = kind === "f" || kind === "t";
	const till = kind === "t" || kind === "T";
	let col = cursor.col;
	// Repeating t/T must skip a match right next to the cursor or it never moves.
	if (repeating && till) col += forward ? 1 : -1;
	for (let found = 0; found < count; ) {
		col += forward ? 1 : -1;
		if (col < 0 || col >= text.length) return undefined;
		if (text[col] === char) found++;
	}
	if (till) col += forward ? -1 : 1;
	return { line: cursor.line, col };
}

const findMotion =
	(kind: string): MotionFn =>
	({ lines, cursor, count, char, env }) => {
		if (!char) return undefined;
		env.lastFind = { kind, char };
		const pos = findInLine(lines, cursor, count, kind, char);
		return pos ? { pos, inclusive: kind === "f" || kind === "t" } : undefined;
	};

const OPPOSITE_FIND: Record<string, string> = { f: "F", F: "f", t: "T", T: "t" };

const repeatFind =
	(reverse: boolean): MotionFn =>
	({ lines, cursor, count, env }) => {
		if (!env.lastFind) return undefined;
		const kind = reverse ? OPPOSITE_FIND[env.lastFind.kind]! : env.lastFind.kind;
		const pos = findInLine(lines, cursor, count, kind, env.lastFind.char, true);
		return pos ? { pos, inclusive: kind === "f" || kind === "t" } : undefined;
	};

// ----------------------------------------------------------- brackets (%)

const BRACKET_PAIRS: Record<string, { match: string; forward: boolean }> = {
	"(": { match: ")", forward: true },
	"[": { match: "]", forward: true },
	"{": { match: "}", forward: true },
	")": { match: "(", forward: false },
	"]": { match: "[", forward: false },
	"}": { match: "{", forward: false },
};

/** Find the bracket matching the one at pos, across lines. */
export function matchBracket(lines: Lines, pos: Pos): Pos | undefined {
	const open = charAt(lines, pos);
	const pair = BRACKET_PAIRS[open];
	if (!pair) return undefined;
	let depth = 0;
	let p: Pos | undefined = pos;
	while (p) {
		const ch = charAt(lines, p);
		if (ch === open) depth++;
		else if (ch === pair.match && --depth === 0) return p;
		p = pair.forward ? nextPos(lines, p) : prevPos(lines, p);
	}
	return undefined;
}

const percentMotion: MotionFn = ({ lines, cursor }) => {
	const text = lineAt(lines, cursor.line);
	for (let col = cursor.col; col < text.length; col++) {
		if (BRACKET_PAIRS[text[col]!]) {
			const pos = matchBracket(lines, { line: cursor.line, col });
			return pos ? { pos, inclusive: true } : undefined;
		}
	}
	return undefined;
};

// ------------------------------------------------------------- paragraphs

const paragraphMotion =
	(direction: 1 | -1): MotionFn =>
	({ lines, cursor, count }) => {
		let line = cursor.line;
		for (let i = 0; i < count; i++) {
			// Skip blank lines next to the cursor, then the paragraph body.
			while (line + direction >= 0 && line + direction < lines.length && lineAt(lines, line + direction) === "") line += direction;
			while (line + direction >= 0 && line + direction < lines.length && lineAt(lines, line + direction) !== "") line += direction;
			line += direction;
			if (line < 0 || line >= lines.length) {
				return { pos: direction === 1 ? endOfBuffer(lines) : { line: 0, col: 0 } };
			}
		}
		return { pos: { line, col: 0 } };
	};

// ----------------------------------------------------------------- search

/** Build a RegExp from a search pattern: smartcase, invalid regex falls back to literal. */
export function searchRegExp(pattern: string): RegExp {
	const flags = /[A-Z]/.test(pattern) ? "g" : "gi";
	try {
		return new RegExp(pattern, flags);
	} catch {
		return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
	}
}

/** Next match of search from cursor, wrapping around the buffer. */
export function findMatch(lines: Lines, cursor: Pos, search: SearchState): Pos | undefined {
	const regex = searchRegExp(search.pattern);
	const matchesOn = (line: number): number[] => {
		const cols: number[] = [];
		for (const m of lineAt(lines, line).matchAll(regex)) {
			cols.push(m.index);
			if (m[0].length === 0) break;
		}
		return cols;
	};
	const total = lines.length;
	for (let step = 0; step <= total; step++) {
		const line = (((search.forward ? cursor.line + step : cursor.line - step) % total) + total) % total;
		let cols = matchesOn(line);
		if (step === 0) cols = cols.filter((c) => (search.forward ? c > cursor.col : c < cursor.col));
		else if (step === total) cols = cols.filter((c) => (search.forward ? c <= cursor.col : c >= cursor.col));
		if (cols.length > 0) return { line, col: search.forward ? cols[0]! : cols[cols.length - 1]! };
	}
	return undefined;
}

const searchMotion =
	(reverse: boolean): MotionFn =>
	({ lines, cursor, count, env }) => {
		if (!env.lastSearch) return undefined;
		const search = { ...env.lastSearch, forward: reverse ? !env.lastSearch.forward : env.lastSearch.forward };
		const pos = repeat(count, cursor, (p) => findMatch(lines, p, search));
		return pos ? { pos } : undefined;
	};

// ------------------------------------------------------------------ table

const left: MotionFn = ({ cursor, count }) => (cursor.col > 0 ? { pos: { line: cursor.line, col: Math.max(0, cursor.col - count) } } : undefined);
const right: MotionFn = ({ lines, cursor, count, env }) => {
	const length = lineAt(lines, cursor.line).length;
	// Operators may reach the virtual newline ("dl" on the last char); plain l stops on the last char.
	const max = env.operator ? length : Math.max(0, length - 1);
	return cursor.col < max ? { pos: { line: cursor.line, col: Math.min(max, cursor.col + count) } } : undefined;
};
const lineEnd: MotionFn = ({ lines, cursor, count }) => {
	const line = Math.min(lines.length - 1, cursor.line + count - 1);
	return { pos: { line, col: Math.max(0, lineAt(lines, line).length - 1) }, inclusive: true, desiredCol: Infinity };
};

/** Every motion key, in Vim notation. */
export const MOTIONS: Record<string, MotionFn> = {
	h: left,
	"<Left>": left,
	"<BS>": left,
	l: right,
	"<Right>": right,
	j: verticalMotion(1),
	"<Down>": verticalMotion(1),
	gj: verticalMotion(1),
	k: verticalMotion(-1),
	"<Up>": verticalMotion(-1),
	gk: verticalMotion(-1),

	w: wordMotion(false),
	W: wordMotion(true),
	b: ({ lines, cursor, count }) => {
		const pos = repeat(count, cursor, (p) => wordBackward(lines, p, false));
		return pos ? { pos } : undefined;
	},
	B: ({ lines, cursor, count }) => {
		const pos = repeat(count, cursor, (p) => wordBackward(lines, p, true));
		return pos ? { pos } : undefined;
	},
	e: ({ lines, cursor, count }) => {
		const pos = repeat(count, cursor, (p) => wordEnd(lines, p, false));
		return pos ? { pos, inclusive: true } : undefined;
	},
	E: ({ lines, cursor, count }) => {
		const pos = repeat(count, cursor, (p) => wordEnd(lines, p, true));
		return pos ? { pos, inclusive: true } : undefined;
	},
	ge: ({ lines, cursor, count }) => {
		const pos = repeat(count, cursor, (p) => wordEndBackward(lines, p, false));
		return pos ? { pos, inclusive: true } : undefined;
	},
	gE: ({ lines, cursor, count }) => {
		const pos = repeat(count, cursor, (p) => wordEndBackward(lines, p, true));
		return pos ? { pos, inclusive: true } : undefined;
	},

	"0": ({ cursor }) => ({ pos: { line: cursor.line, col: 0 }, desiredCol: 0 }),
	"<Home>": ({ cursor }) => ({ pos: { line: cursor.line, col: 0 }, desiredCol: 0 }),
	g0: ({ cursor }) => ({ pos: { line: cursor.line, col: 0 }, desiredCol: 0 }),
	"^": ({ lines, cursor }) => ({ pos: { line: cursor.line, col: firstNonBlank(lineAt(lines, cursor.line)) } }),
	$: lineEnd,
	"<End>": lineEnd,
	g$: lineEnd,
	g_: ({ lines, cursor, count }) => {
		const line = Math.min(lines.length - 1, cursor.line + count - 1);
		const text = lineAt(lines, line);
		return { pos: { line, col: Math.max(0, text.trimEnd().length - 1) }, inclusive: true };
	},
	"|": ({ lines, cursor, count }) => ({
		pos: { line: cursor.line, col: Math.min(count - 1, Math.max(0, lineAt(lines, cursor.line).length - 1)) },
		desiredCol: count - 1,
	}),
	gg: toLine(() => 0),
	G: toLine((lines) => lines.length - 1),
	_: relativeLine((count) => count - 1),
	"+": relativeLine((count) => count),
	"-": relativeLine((count) => -count),

	f: findMotion("f"),
	F: findMotion("F"),
	t: findMotion("t"),
	T: findMotion("T"),
	";": repeatFind(false),
	",": repeatFind(true),

	"%": percentMotion,
	"}": paragraphMotion(1),
	"{": paragraphMotion(-1),
	n: searchMotion(false),
	N: searchMotion(true),
};

/** Motions that need one more character typed after them. */
export const CHAR_MOTIONS = new Set(["f", "F", "t", "T"]);
