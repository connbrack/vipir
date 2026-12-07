/**
 * VimEngine: runs parsed commands (core/parser.ts) against a text buffer.
 *
 * Pure apart from the Registers it is given: no pi or terminal access, so it
 * is fully unit-testable. The editor loads the prompt text in, calls
 * execute(), then copies lines/cursor back and switches mode as told.
 *
 * Owns: cursor column memory, f/t and search state, visual selection,
 * undo/redo history (Vim style: one entry per change, one per insert session).
 */

import { type FindState, type MotionEnv, MOTIONS, type SearchState } from "./motions.ts";
import type { VimCommand } from "./parser.ts";
import type { Registers, RegisterValue } from "./registers.ts";
import {
	clampInsert,
	clampNormal,
	comparePos,
	firstNonBlank,
	getText,
	lineAt,
	orderPos,
	type Pos,
	prevPos,
	replaceRange,
} from "./text.ts";
import { type TextRange, textObject } from "./textobjects.ts";

export type EngineMode = "normal" | "visual" | "visual-line";

export interface EngineResult {
	/** Mode to switch to. Undefined keeps the current one. */
	mode?: "normal" | "insert" | "visual" | "visual-line" | "search-forward" | "search-backward";
	/** Repeat the coming insert this many times in total (3ix). */
	insertCount?: number;
	/** The command changed text and can be repeated with ".". */
	repeatable?: boolean;
	/** Vim would beep: invalid motion, nothing to paste, ... */
	failed?: boolean;
	message?: string;
}

interface Snapshot {
	lines: string[];
	cursor: Pos;
}

interface Selection {
	anchor: Pos;
	linewise: boolean;
}

/** Indent unit for > and <. */
const SHIFT = "  ";
const UNDO_LIMIT = 200;

const CASE_OPS: Record<string, (s: string) => string> = {
	"g~": (s) => [...s].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(""),
	gu: (s) => s.toLowerCase(),
	gU: (s) => s.toUpperCase(),
};

export class VimEngine {
	lines: string[] = [""];
	cursor: Pos = { line: 0, col: 0 };

	private desiredCol = 0;
	private lastFind: FindState | undefined;
	lastSearch: SearchState | undefined;
	private selection: Selection | undefined;
	private lastSelection: { anchor: Pos; cursor: Pos; linewise: boolean } | undefined;
	private lastInsertPos: Pos | undefined;

	private undoStack: Snapshot[] = [];
	private redoStack: Snapshot[] = [];
	private insertSnapshot: Snapshot | undefined;

	private readonly registers: Registers;

	constructor(registers: Registers) {
		this.registers = registers;
	}

	// ------------------------------------------------------------ state io

	load(lines: readonly string[], cursor: Pos): void {
		this.lines = lines.length > 0 ? [...lines] : [""];
		this.cursor = { ...cursor };
	}

	get mode(): EngineMode {
		if (!this.selection) return "normal";
		return this.selection.linewise ? "visual-line" : "visual";
	}

	/** Current visual selection: start inclusive, end exclusive. */
	visualRange(): TextRange | undefined {
		if (!this.selection) return undefined;
		return this.selectionRange(this.selection.anchor, this.cursor, this.selection.linewise);
	}

	enterVisual(linewise: boolean): void {
		this.selection = { anchor: { ...this.cursor }, linewise };
	}

	exitVisual(): void {
		if (this.selection) this.lastSelection = { anchor: this.selection.anchor, cursor: { ...this.cursor }, linewise: this.selection.linewise };
		this.selection = undefined;
		this.cursor = clampNormal(this.lines, this.cursor);
	}

	// ---------------------------------------------------- undo and inserts

	private snapshot(): Snapshot {
		return { lines: [...this.lines], cursor: { ...this.cursor } };
	}

	private pushUndo(snapshot: Snapshot): void {
		this.undoStack.push(snapshot);
		if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
		this.redoStack = [];
	}

	/** Forget undo history (the prompt was submitted). */
	resetHistory(): void {
		this.undoStack = [];
		this.redoStack = [];
		this.insertSnapshot = undefined;
	}

	/** Called by the editor whenever insert mode starts (including from a command). */
	beginInsert(): void {
		this.insertSnapshot ??= this.snapshot();
	}

	/** Called when insert mode ends, after load() with the edited text. */
	endInsert(): void {
		const before = this.insertSnapshot;
		this.insertSnapshot = undefined;
		this.lastInsertPos = { ...this.cursor };
		if (before && before.lines.join("\n") !== this.lines.join("\n")) this.pushUndo(before);
	}

	private undo(count: number): EngineResult {
		for (let i = 0; i < count; i++) {
			const snapshot = this.undoStack.pop();
			if (!snapshot) return { failed: true, message: "Already at oldest change" };
			this.redoStack.push(this.snapshot());
			this.lines = snapshot.lines;
			this.cursor = clampNormal(this.lines, snapshot.cursor);
		}
		return {};
	}

	private redo(count: number): EngineResult {
		for (let i = 0; i < count; i++) {
			const snapshot = this.redoStack.pop();
			if (!snapshot) return { failed: true, message: "Already at newest change" };
			this.undoStack.push(this.snapshot());
			this.lines = snapshot.lines;
			this.cursor = clampNormal(this.lines, snapshot.cursor);
		}
		return {};
	}

	// --------------------------------------------------------------- execute

	execute(command: VimCommand): EngineResult {
		const before = this.snapshot();
		const result = this.selection ? this.executeVisual(command) : this.executeNormal(command);
		if (result.mode === "insert") {
			// The change and the following typing form one undo step.
			this.insertSnapshot = before;
		} else if (before.lines.join("\n") !== this.lines.join("\n") && command.key !== "u" && command.key !== "<C-r>") {
			this.pushUndo(before);
		}
		if (result.mode !== "insert" && !this.selection) this.cursor = clampNormal(this.lines, this.cursor);
		return result;
	}

	/** Run a search entered on the / or ? line. */
	search(pattern: string, forward: boolean, count = 1): EngineResult {
		const effective = pattern || this.lastSearch?.pattern;
		if (!effective) return { failed: true, message: "E35: No previous regular expression" };
		this.lastSearch = { pattern: effective, forward };
		return this.moveBy({ kind: "motion", key: "n", count });
	}

	private motionEnv(operator?: string): MotionEnv {
		return { desiredCol: this.desiredCol, lastFind: this.lastFind, lastSearch: this.lastSearch, operator };
	}

	private runMotion(command: VimCommand, operator?: string) {
		const env = this.motionEnv(operator);
		const result = MOTIONS[command.key]?.({
			lines: this.lines,
			cursor: this.cursor,
			count: command.count ?? 1,
			hasCount: command.count !== undefined,
			env,
			char: command.char,
		});
		this.lastFind = env.lastFind;
		return result;
	}

	private moveBy(command: VimCommand): EngineResult {
		const result = this.runMotion(command);
		if (!result) return { failed: true };
		this.cursor = this.selection ? clampInsert(this.lines, result.pos) : clampNormal(this.lines, result.pos);
		if (this.selection && this.cursor.col >= lineAt(this.lines, this.cursor.line).length) this.cursor = clampNormal(this.lines, this.cursor);
		this.desiredCol = result.desiredCol ?? this.cursor.col;
		return {};
	}

	// ---------------------------------------------------------- normal mode

	private executeNormal(command: VimCommand): EngineResult {
		const count = command.count ?? 1;
		if (command.operator) return this.executeOperator(command);
		if (command.kind === "motion") return this.moveBy(command);
		if (command.kind !== "command") return { failed: true };

		const { line, col } = this.cursor;
		const text = lineAt(this.lines, line);
		const op = (operator: string, key: string, kind: VimCommand["kind"] = "motion", c = command.count) =>
			this.executeOperator({ operator, key, kind, count: c, register: command.register });

		switch (command.key) {
			case "x":
				return text.length === 0 ? { failed: true } : op("d", "l");
			case "X":
				return col === 0 ? { failed: true } : op("d", "h");
			case "D":
				return op("d", "$");
			case "C":
				return op("c", "$");
			case "Y":
				return op("y", "y", "line");
			case "s":
				if (text.length === 0) return this.startInsert(this.cursor, count);
				return op("c", "l");
			case "S":
				return op("c", "c", "line");
			case "r":
				return this.replaceChars(command.char ?? "", count);
			case "~":
				return this.toggleCaseForward(count);
			case "J":
			case "gJ":
				return this.joinLines(line, Math.max(2, count), command.key === "J");
			case "p":
			case "P":
				return this.paste(command.register, count, command.key === "p");
			case "u":
				return this.undo(count);
			case "<C-r>":
				return this.redo(count);
			case "i":
				return this.startInsert(this.cursor, count);
			case "a":
				return this.startInsert({ line, col: Math.min(col + 1, text.length) }, count);
			case "I":
				return this.startInsert({ line, col: firstNonBlank(text) }, count);
			case "gI":
				return this.startInsert({ line, col: 0 }, count);
			case "A":
				return this.startInsert({ line, col: text.length }, count);
			case "gi":
				return this.startInsert(clampInsert(this.lines, this.lastInsertPos ?? this.cursor), count);
			case "o":
			case "O": {
				const at = command.key === "o" ? line + 1 : line;
				this.lines.splice(at, 0, "");
				return { ...this.startInsert({ line: at, col: 0 }, count), repeatable: true };
			}
			case "v":
			case "V":
				this.enterVisual(command.key === "V");
				return { mode: command.key === "V" ? "visual-line" : "visual" };
			case "gv":
				if (!this.lastSelection) return { failed: true };
				this.selection = { anchor: clampNormal(this.lines, this.lastSelection.anchor), linewise: this.lastSelection.linewise };
				this.cursor = clampNormal(this.lines, this.lastSelection.cursor);
				return { mode: this.lastSelection.linewise ? "visual-line" : "visual" };
			case "*":
			case "#":
				return this.searchWordUnderCursor(command.key === "*", count);
			case "/":
				return { mode: "search-forward" };
			case "?":
				return { mode: "search-backward" };
			case "<C-a>":
			case "<C-x>":
				return this.increment(command.key === "<C-a>" ? count : -count);
		}
		return { failed: true };
	}

	private startInsert(pos: Pos, count: number): EngineResult {
		this.cursor = clampInsert(this.lines, pos);
		return { mode: "insert", insertCount: count, repeatable: true };
	}

	// ------------------------------------------------------------ operators

	private executeOperator(command: VimCommand): EngineResult {
		const range = this.rangeFor(command);
		if (!range) return { failed: true };
		return { ...this.applyOperator(command.operator!, range, command.register), repeatable: command.operator !== "y" };
	}

	/** Range an operator command would act on, without changing anything. */
	rangeFor(command: VimCommand): TextRange | undefined {
		const operator = command.operator ?? "y";
		const count = command.count ?? 1;
		let range: TextRange | undefined;

		if (command.kind === "line") {
			const last = this.cursor.line + count - 1;
			if (last >= this.lines.length && count > 1 && operator !== "d" && operator !== "y") return undefined;
			const end = Math.min(last, this.lines.length - 1);
			range = { start: { line: this.cursor.line, col: 0 }, end: { line: end, col: lineAt(this.lines, end).length }, linewise: true };
		} else if (command.kind === "textobject") {
			range = textObject(command.key[0] as "i" | "a", command.key.slice(1))?.(this.lines, this.cursor, count);
		} else {
			const motion = this.runMotion(command, operator);
			if (!motion) return undefined;
			range = this.motionRange(this.cursor, motion.pos, motion.linewise ?? false, motion.inclusive ?? false);
		}
		return range;
	}

	private motionRange(from: Pos, to: Pos, linewise: boolean, inclusive: boolean): TextRange {
		const [start, end] = orderPos(from, to);
		if (linewise) {
			return { start: { line: start.line, col: 0 }, end: { line: end.line, col: lineAt(this.lines, end.line).length }, linewise: true };
		}
		let exclusiveEnd = inclusive ? { line: end.line, col: Math.min(end.col + 1, lineAt(this.lines, end.line).length) } : end;
		// Vim's exclusive rule: an end at column 0 of a later line moves to the end of the previous line.
		if (!inclusive && end.col === 0 && end.line > start.line) {
			exclusiveEnd = { line: end.line - 1, col: lineAt(this.lines, end.line - 1).length };
		}
		return { start, end: exclusiveEnd };
	}

	private selectionRange(anchor: Pos, cursor: Pos, linewise: boolean): TextRange {
		const [start, end] = orderPos(anchor, cursor);
		if (linewise) return this.motionRange(start, end, true, false);
		return { start, end: { line: end.line, col: Math.min(end.col + 1, lineAt(this.lines, end.line).length) } };
	}

	private applyOperator(operator: string, range: TextRange, register: string | undefined): EngineResult {
		if (range.linewise) return this.applyLinewise(operator, range.start.line, range.end.line, register);
		const { start, end } = range;
		const text = getText(this.lines, start, end);
		const value: RegisterValue = { text, linewise: false };

		switch (operator) {
			case "y":
				this.registers.write(register, value, "yank");
				this.cursor = start;
				return {};
			case "d":
			case "c": {
				this.registers.write(register, value, "delete");
				this.lines = replaceRange(this.lines, start, end, "").lines;
				if (operator === "c") return this.setCursorInsert(start);
				this.cursor = start;
				return {};
			}
			case ">":
			case "<lt>":
				return this.applyLinewise(operator, start.line, end.col === 0 && end.line > start.line ? end.line - 1 : end.line, register);
			default: {
				const transform = CASE_OPS[operator];
				if (!transform) return { failed: true };
				this.lines = replaceRange(this.lines, start, end, transform(text)).lines;
				this.cursor = start;
				return {};
			}
		}
	}

	private setCursorInsert(pos: Pos): EngineResult {
		this.cursor = clampInsert(this.lines, pos);
		return { mode: "insert", insertCount: 1 };
	}

	private applyLinewise(operator: string, first: number, last: number, register: string | undefined): EngineResult {
		const block = this.lines.slice(first, last + 1);
		const value: RegisterValue = { text: block.join("\n"), linewise: true };

		switch (operator) {
			case "y":
				this.registers.write(register, value, "yank");
				if (this.cursor.line !== first) this.cursor = { line: first, col: this.cursor.col };
				return {};
			case "d": {
				this.registers.write(register, value, "delete");
				this.lines.splice(first, last - first + 1);
				if (this.lines.length === 0) this.lines = [""];
				const line = Math.min(first, this.lines.length - 1);
				this.cursor = { line, col: firstNonBlank(lineAt(this.lines, line)) };
				return {};
			}
			case "c": {
				this.registers.write(register, value, "delete");
				const indent = block[0]!.slice(0, firstNonBlank(block[0]!));
				this.lines.splice(first, last - first + 1, indent);
				return this.setCursorInsert({ line: first, col: indent.length });
			}
			case ">":
				for (let l = first; l <= last; l++) if (this.lines[l]) this.lines[l] = SHIFT + this.lines[l];
				this.cursor = { line: first, col: firstNonBlank(lineAt(this.lines, first)) };
				return {};
			case "<lt>":
				for (let l = first; l <= last; l++) {
					const text = this.lines[l]!;
					const remove = text.startsWith("\t") ? 1 : Math.min(SHIFT.length, firstNonBlank(text));
					this.lines[l] = text.slice(remove);
				}
				this.cursor = { line: first, col: firstNonBlank(lineAt(this.lines, first)) };
				return {};
			default: {
				const transform = CASE_OPS[operator];
				if (!transform) return { failed: true };
				for (let l = first; l <= last; l++) this.lines[l] = transform(this.lines[l]!);
				this.cursor = { line: first, col: this.cursor.line === first ? this.cursor.col : 0 };
				return {};
			}
		}
	}

	// ------------------------------------------------------- simple changes

	private replaceChars(char: string, count: number): EngineResult {
		const { line, col } = this.cursor;
		const text = lineAt(this.lines, line);
		if (!char || col + count > text.length) return { failed: true };
		this.lines[line] = text.slice(0, col) + char.repeat(count) + text.slice(col + count);
		this.cursor = { line, col: col + count - 1 };
		return { repeatable: true };
	}

	private toggleCaseForward(count: number): EngineResult {
		const { line, col } = this.cursor;
		const text = lineAt(this.lines, line);
		if (text.length === 0) return { failed: true };
		const end = Math.min(text.length, col + count);
		this.lines[line] = text.slice(0, col) + CASE_OPS["g~"]!(text.slice(col, end)) + text.slice(end);
		this.cursor = { line, col: Math.min(end, text.length - 1) };
		return { repeatable: true };
	}

	private joinLines(first: number, count: number, withSpace: boolean): EngineResult {
		const last = Math.min(this.lines.length - 1, first + count - 1);
		if (last === first) return { failed: true };
		let joined = this.lines[first]!;
		let joinCol = 0;
		for (let l = first + 1; l <= last; l++) {
			let next = this.lines[l]!;
			if (withSpace) {
				next = next.trimStart();
				joined = joined.replace(/[ \t]+$/, "");
				const space = joined.length > 0 && next.length > 0 && !next.startsWith(")") ? " " : "";
				joinCol = joined.length;
				joined += space + next;
			} else {
				joinCol = joined.length;
				joined += next;
			}
		}
		this.lines.splice(first, last - first + 1, joined);
		this.cursor = { line: first, col: joinCol };
		return { repeatable: true };
	}

	private paste(register: string | undefined, count: number, after: boolean): EngineResult {
		const value = this.registers.read(register);
		if (!value) return { failed: true, message: "E353: Nothing in register" };
		if (value.linewise) {
			const block = Array.from({ length: count }, () => value.text.split("\n")).flat();
			const at = after ? this.cursor.line + 1 : this.cursor.line;
			this.lines.splice(at, 0, ...block);
			this.cursor = { line: at, col: firstNonBlank(block[0] ?? "") };
			return { repeatable: true };
		}
		const text = value.text.repeat(count);
		const lineLength = lineAt(this.lines, this.cursor.line).length;
		const at = after && lineLength > 0 ? { line: this.cursor.line, col: this.cursor.col + 1 } : this.cursor;
		const { lines, end } = replaceRange(this.lines, at, at, text);
		this.lines = lines;
		// Single-line paste: cursor on its last char. Multi-line: at its start.
		this.cursor = text.includes("\n") ? at : { line: end.line, col: Math.max(0, end.col - 1) };
		return { repeatable: true };
	}

	private searchWordUnderCursor(forward: boolean, count: number): EngineResult {
		const text = lineAt(this.lines, this.cursor.line);
		const match = [...text.matchAll(/[\p{L}\p{N}_]+/gu)].find((m) => m.index + m[0].length > this.cursor.col);
		if (!match) return { failed: true, message: "E348: No string under cursor" };
		this.cursor = { line: this.cursor.line, col: match.index };
		const escaped = match[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return this.search(`\\b${escaped}\\b`, forward, count);
	}

	private increment(delta: number): EngineResult {
		const { line, col } = this.cursor;
		const text = lineAt(this.lines, line);
		const match = [...text.matchAll(/-?\d+/g)].find((m) => m.index + m[0].length > col);
		if (!match) return { failed: true };
		const value = String(Number(match[0]) + delta);
		this.lines[line] = text.slice(0, match.index) + value + text.slice(match.index + match[0].length);
		this.cursor = { line, col: match.index + value.length - 1 };
		return { repeatable: true };
	}

	// ----------------------------------------------------------- visual mode

	private executeVisual(command: VimCommand): EngineResult {
		const selection = this.selection!;
		if (command.kind === "motion") return this.moveBy(command);
		if (command.kind === "textobject") return this.selectTextObject(command);

		const range = this.selectionRange(selection.anchor, this.cursor, selection.linewise);
		const lineRange = this.selectionRange(selection.anchor, this.cursor, true);
		const finish = (result: EngineResult): EngineResult => {
			this.exitVisual();
			if (result.mode === "insert") this.cursor = clampInsert(this.lines, this.cursor);
			return { mode: "normal", ...result };
		};

		switch (command.key) {
			case "o":
			case "O":
				[selection.anchor, this.cursor] = [this.cursor, selection.anchor];
				return {};
			case "v":
			case "V": {
				const linewise = command.key === "V";
				if (selection.linewise === linewise) return finish({});
				selection.linewise = linewise;
				return { mode: linewise ? "visual-line" : "visual" };
			}
			case "d":
			case "x":
				return finish(this.applyOperator("d", range, command.register));
			case "X":
			case "D":
				return finish(this.applyOperator("d", lineRange, command.register));
			case "y":
				return finish(this.applyOperator("y", range, command.register));
			case "Y":
				return finish(this.applyOperator("y", lineRange, command.register));
			case "c":
			case "s":
				return finish(this.applyOperator("c", range, command.register));
			case "C":
			case "S":
			case "R":
				return finish(this.applyOperator("c", lineRange, command.register));
			case ">":
			case "<lt>":
				return finish(this.applyOperator(command.key, lineRange, command.register));
			case "~":
			case "g~":
				return finish(this.applyOperator("g~", range, command.register));
			case "u":
			case "gu":
				return finish(this.applyOperator("gu", range, command.register));
			case "U":
			case "gU":
				return finish(this.applyOperator("gU", range, command.register));
			case "J":
			case "gJ": {
				const { start, end } = lineRange;
				return finish(this.joinLines(start.line, Math.max(2, end.line - start.line + 1), command.key === "J"));
			}
			case "r": {
				if (!command.char) return finish({ failed: true });
				const { start, end } = range;
				const text = getText(this.lines, start, end).replace(/[^\n]/g, command.char);
				this.lines = replaceRange(this.lines, start, end, text).lines;
				this.cursor = start;
				return finish({});
			}
			case "p":
			case "P": {
				// Read first: deleting the selection overwrites the unnamed register.
				const value = this.registers.read(command.register);
				if (!value) return finish({ failed: true });
				this.applyOperator("d", range, command.key === "P" ? "_" : undefined);
				if (range.linewise && !value.linewise) this.lines.splice(this.cursor.line, 0, "");
				const { lines } = replaceRange(this.lines, this.cursor, this.cursor, value.text);
				this.lines = lines;
				return finish({});
			}
			case "*":
			case "#": {
				const pattern = getText(this.lines, range.start, range.end).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
				finish({});
				return { mode: "normal", ...this.search(pattern, command.key === "*", command.count ?? 1) };
			}
		}
		return { failed: true };
	}

	private selectTextObject(command: VimCommand): EngineResult {
		const range = textObject(command.key[0] as "i" | "a", command.key.slice(1))?.(this.lines, this.cursor, command.count ?? 1);
		if (!range) return { failed: true };
		const selection = this.selection!;
		const last = prevPos(this.lines, range.end) ?? range.end;
		if (comparePos(selection.anchor, this.cursor) === 0 || comparePos(range.start, selection.anchor) < 0) selection.anchor = range.start;
		this.cursor = last.col >= lineAt(this.lines, last.line).length && last.col > 0 ? { line: last.line, col: last.col - 1 } : last;
		if (range.linewise && !selection.linewise) {
			selection.linewise = true;
			return { mode: "visual-line" };
		}
		return {};
	}
}
