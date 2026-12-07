/**
 * Text objects (iw, a", i(, ip, ...) as pure functions.
 *
 * Each returns a range: start inclusive, end exclusive, optionally linewise.
 * Used after an operator ("diw") or in visual mode ("viw").
 */

import { matchBracket } from "./motions.ts";
import { charAt, charClass, lineAt, type Lines, nextPos, type Pos, prevPos } from "./text.ts";

export interface TextRange {
	start: Pos;
	/** Exclusive. */
	end: Pos;
	linewise?: boolean;
}

type TextObjectFn = (lines: Lines, cursor: Pos, count: number) => TextRange | undefined;

// ------------------------------------------------------------------ words

function wordObject(big: boolean, around: boolean): TextObjectFn {
	return (lines, cursor) => {
		const text = lineAt(lines, cursor.line);
		if (text.length === 0) return undefined;
		const col = Math.min(cursor.col, text.length - 1);
		const cls = charClass(text[col]!, big);
		let start = col;
		let end = col + 1;
		while (start > 0 && charClass(text[start - 1]!, big) === cls) start--;
		while (end < text.length && charClass(text[end]!, big) === cls) end++;
		if (around) {
			if (cls === 0) {
				// On blanks: "aw" is the blanks plus the following word.
				const nextCls = end < text.length ? charClass(text[end]!, big) : -1;
				while (end < text.length && charClass(text[end]!, big) === nextCls) end++;
			} else if (end < text.length && charClass(text[end]!, big) === 0) {
				while (end < text.length && charClass(text[end]!, big) === 0) end++;
			} else {
				// No trailing blanks: take leading ones instead.
				while (start > 0 && charClass(text[start - 1]!, big) === 0) start--;
			}
		}
		return { start: { line: cursor.line, col: start }, end: { line: cursor.line, col: end } };
	};
}

// ----------------------------------------------------------------- quotes

function quoteObject(quote: string, around: boolean): TextObjectFn {
	return (lines, cursor) => {
		const text = lineAt(lines, cursor.line);
		// Quote positions on the line, ignoring backslash-escaped ones.
		const positions: number[] = [];
		for (let i = 0; i < text.length; i++) if (text[i] === quote && text[i - 1] !== "\\") positions.push(i);
		let open = -1;
		let close = -1;
		for (let i = 0; i + 1 < positions.length; i += 2) {
			const [a, b] = [positions[i]!, positions[i + 1]!];
			if (cursor.col >= a && cursor.col <= b) [open, close] = [a, b];
			else if (open === -1 && a > cursor.col) [open, close] = [a, b];
			if (open !== -1) break;
		}
		if (open === -1) return undefined;
		if (!around) return { start: { line: cursor.line, col: open + 1 }, end: { line: cursor.line, col: close } };
		let start = open;
		let end = close + 1;
		if (/[ \t]/.test(text[end] ?? "")) while (/[ \t]/.test(text[end] ?? "")) end++;
		else while (start > 0 && /[ \t]/.test(text[start - 1]!)) start--;
		return { start: { line: cursor.line, col: start }, end: { line: cursor.line, col: end } };
	};
}

// --------------------------------------------------------------- brackets

function bracketObject(open: string, close: string, around: boolean): TextObjectFn {
	return (lines, cursor, count) => {
		// Walk back to the count-th unmatched opening bracket.
		let depth = 0;
		let found = 0;
		let openPos: Pos | undefined;
		let pos: Pos | undefined = cursor;
		const under = charAt(lines, cursor);
		// On a closing bracket: its partner is the first unmatched opener behind it.
		if (under === close) pos = prevPos(lines, cursor);
		// On an opening bracket: it counts as the first enclosing one.
		else if (under === open) {
			found = 1;
			if (count === 1) openPos = cursor;
			pos = prevPos(lines, cursor);
		}
		while (pos && !openPos) {
			const ch = charAt(lines, pos);
			if (ch === close) depth++;
			else if (ch === open) {
				if (depth === 0 && ++found === count) {
					openPos = pos;
					break;
				}
				if (depth > 0) depth--;
			}
			pos = prevPos(lines, pos);
		}
		if (!openPos) return undefined;
		const closePos = matchBracket(lines, openPos);
		if (!closePos) return undefined;
		if (around) return { start: openPos, end: nextPos(lines, closePos) ?? { ...closePos, col: closePos.col + 1 } };

		let start = nextPos(lines, openPos)!;
		let end = closePos;
		// Brackets on their own lines: keep the line structure (like Vim's "di{").
		let ownLines = 0;
		if (start.col >= lineAt(lines, start.line).length && start.line < end.line) {
			start = { line: start.line + 1, col: 0 };
			ownLines++;
		}
		if (end.line > start.line && lineAt(lines, end.line).slice(0, end.col).trim() === "") {
			end = { line: end.line - 1, col: lineAt(lines, end.line - 1).length };
			ownLines++;
		}
		// Both brackets on their own lines: the inside is whole lines.
		return { start, end, linewise: ownLines === 2 && start.line <= end.line };
	};
}

// ------------------------------------------------------------- paragraphs

function paragraphObject(around: boolean): TextObjectFn {
	return (lines, cursor, count) => {
		const blank = (line: number) => lineAt(lines, line).trim() === "";
		const kind = blank(cursor.line);
		let first = cursor.line;
		while (first > 0 && blank(first - 1) === kind) first--;
		let last = cursor.line;
		for (let i = 0; i < count; i++) {
			if (i > 0) last++;
			const k = blank(last);
			while (last + 1 < lines.length && blank(last + 1) === k) last++;
		}
		if (around && last + 1 < lines.length) {
			const k = blank(last + 1);
			last++;
			while (last + 1 < lines.length && blank(last + 1) === k) last++;
		}
		return { start: { line: first, col: 0 }, end: { line: last, col: lineAt(lines, last).length }, linewise: true };
	};
}

// ------------------------------------------------------------------ table

const OBJECT_KINDS: Record<string, (around: boolean) => TextObjectFn> = {
	w: (a) => wordObject(false, a),
	W: (a) => wordObject(true, a),
	'"': (a) => quoteObject('"', a),
	"'": (a) => quoteObject("'", a),
	"`": (a) => quoteObject("`", a),
	"(": (a) => bracketObject("(", ")", a),
	")": (a) => bracketObject("(", ")", a),
	b: (a) => bracketObject("(", ")", a),
	"[": (a) => bracketObject("[", "]", a),
	"]": (a) => bracketObject("[", "]", a),
	"{": (a) => bracketObject("{", "}", a),
	"}": (a) => bracketObject("{", "}", a),
	B: (a) => bracketObject("{", "}", a),
	"<lt>": (a) => bracketObject("<", ">", a),
	">": (a) => bracketObject("<", ">", a),
	p: (a) => paragraphObject(a),
};

/** Look up a text object by its two keys, e.g. ("i", "w"). */
export function textObject(prefix: "i" | "a", key: string): TextObjectFn | undefined {
	return OBJECT_KINDS[key]?.(prefix === "a");
}

export function isTextObjectKey(key: string): boolean {
	return key in OBJECT_KINDS;
}
