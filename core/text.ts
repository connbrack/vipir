/**
 * Text buffer primitives shared by motions, text objects and operators.
 *
 * Positions are { line, col } with col as a string index. A col equal to the
 * line length is the "virtual newline" at the end of the line; motions use it
 * to cross line boundaries and operators use it as an exclusive end.
 */

export interface Pos {
	line: number;
	col: number;
}

export type Lines = readonly string[];

export function lineAt(lines: Lines, line: number): string {
	return lines[line] ?? "";
}

/** Character at pos, or "\n" at the virtual newline. */
export function charAt(lines: Lines, pos: Pos): string {
	const text = lineAt(lines, pos.line);
	return pos.col < text.length ? text[pos.col]! : "\n";
}

export function nextPos(lines: Lines, pos: Pos): Pos | undefined {
	if (pos.col < lineAt(lines, pos.line).length) return { line: pos.line, col: pos.col + 1 };
	if (pos.line < lines.length - 1) return { line: pos.line + 1, col: 0 };
	return undefined;
}

export function prevPos(lines: Lines, pos: Pos): Pos | undefined {
	if (pos.col > 0) return { line: pos.line, col: pos.col - 1 };
	if (pos.line > 0) return { line: pos.line - 1, col: lineAt(lines, pos.line - 1).length };
	return undefined;
}

export function comparePos(a: Pos, b: Pos): number {
	return a.line - b.line || a.col - b.col;
}

export function orderPos(a: Pos, b: Pos): [Pos, Pos] {
	return comparePos(a, b) <= 0 ? [a, b] : [b, a];
}

export function isBlank(ch: string): boolean {
	return ch === " " || ch === "\t" || ch === "\n";
}

/** Word classes: 0 blank, 1 keyword characters, 2 other punctuation. WORDs treat 1 and 2 alike. */
export function charClass(ch: string, bigWord: boolean): number {
	if (isBlank(ch)) return 0;
	if (bigWord) return 1;
	return /[\p{L}\p{N}_]/u.test(ch) ? 1 : 2;
}

/** Index of the first non-blank character (or line length). */
export function firstNonBlank(text: string): number {
	const match = text.match(/^[ \t]*/);
	return match ? match[0].length : 0;
}

/** Clamp a cursor for normal mode: on a real character, never past the last one. */
export function clampNormal(lines: Lines, pos: Pos): Pos {
	const line = Math.max(0, Math.min(pos.line, lines.length - 1));
	const length = lineAt(lines, line).length;
	return { line, col: Math.max(0, Math.min(pos.col, length - 1)) };
}

/** Clamp a cursor for insert mode: may sit after the last character. */
export function clampInsert(lines: Lines, pos: Pos): Pos {
	const line = Math.max(0, Math.min(pos.line, lines.length - 1));
	return { line, col: Math.max(0, Math.min(pos.col, lineAt(lines, line).length)) };
}

/** Text between start (inclusive) and end (exclusive). */
export function getText(lines: Lines, start: Pos, end: Pos): string {
	if (start.line === end.line) return lineAt(lines, start.line).slice(start.col, end.col);
	const parts = [lineAt(lines, start.line).slice(start.col)];
	for (let l = start.line + 1; l < end.line; l++) parts.push(lineAt(lines, l));
	parts.push(lineAt(lines, end.line).slice(0, end.col));
	return parts.join("\n");
}

/** Replace start..end (exclusive) with text. Returns new lines and the position after the inserted text. */
export function replaceRange(lines: Lines, start: Pos, end: Pos, text: string): { lines: string[]; end: Pos } {
	const before = lineAt(lines, start.line).slice(0, start.col);
	const after = lineAt(lines, end.line).slice(end.col);
	const inserted = text.split("\n");
	const lastInserted = inserted[inserted.length - 1]!;
	const newLines = inserted.map((part, i) => (i === 0 ? before + part : part));
	newLines[newLines.length - 1] += after;
	const result = [...lines.slice(0, start.line), ...newLines, ...lines.slice(end.line + 1)];
	const endLine = start.line + inserted.length - 1;
	const endCol = inserted.length === 1 ? before.length + lastInserted.length : lastInserted.length;
	return { lines: result, end: { line: endLine, col: endCol } };
}
