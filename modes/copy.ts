/**
 * Copy mode: vim keys over pi's rendered fullscreen transcript.
 *
 * Nothing is redrawn by vim-mode. The cursor and visual selection are shown
 * with pi's own text selection (the same one a mouse drag makes), and yanks
 * go through pi's own getActiveSelectionText(), so whatever pi or other
 * extensions strip when copying (code-box borders, markers, ...) is stripped
 * here too.
 *
 * The rendered rows (ANSI removed) are loaded into a read-only VimEngine, so
 * motions, counts, text objects, visual mode and search work as in the prompt.
 * Rows are screen rows: a wrapped paragraph is several lines.
 *
 * Relies on undocumented TuiAltScreen members (pi 1.7.0), all listed in
 * `AltScreenInternals` below.
 */

import { stripTerminalSequences, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { type EngineResult, VimEngine } from "../core/engine.ts";
import type { VimCommand } from "../core/parser.ts";
import { type Clipboard, Registers } from "../core/registers.ts";
import type { Pos } from "../core/text.ts";
import type { TextRange } from "../core/textobjects.ts";

interface ScrollViewInternals {
	scrollTop: number;
	viewportHeight: number;
	contentHeight: number;
	scrollTo(top: number, options?: { disableFollow?: boolean }): void;
}

interface SelectionPoint {
	row: number;
	col: number;
	scrollView: ScrollViewInternals;
	/** End column is exclusive when true. */
	boundary?: boolean;
}

interface AltScreenInternals {
	getPrimaryScrollView?(): ScrollViewInternals;
	getSelectionSourceLine(point: { row: number; col: number; scrollView: ScrollViewInternals }): string;
	getActiveSelectionText(): string | undefined;
	resetTextSelection(): void;
	flash(message: string, durationMs?: number): void;
	selectionAnchor: SelectionPoint | undefined;
	selectionFocus: SelectionPoint | undefined;
	requestRender(): void;
}

/** Commands allowed in copy mode (read-only). */
const NORMAL_ALLOWED = new Set(["v", "V", "gv", "Y", "*", "#", "/", "?"]);
const VISUAL_ALLOWED = new Set(["y", "Y", "o", "O", "v", "V", "*", "#"]);

/** The engine needs registers; copy mode never reads them, so give it a no-op clipboard. */
const NULL_CLIPBOARD: Clipboard = { write: () => {}, read: () => undefined };

export type CopyKeyResult = "continue" | "exit" | "search-forward" | "search-backward";

export class TranscriptCopy {
	private readonly tui: AltScreenInternals;
	private readonly scrollView: ScrollViewInternals;
	private readonly registers: Registers;
	private readonly engine: VimEngine;

	/** Fails (returns undefined) outside pi's fullscreen tuiMode. */
	static open(tui: TUI, registers: Registers): TranscriptCopy | undefined {
		const internals = tui as unknown as AltScreenInternals;
		const scrollView = internals.getPrimaryScrollView?.();
		if (!scrollView || typeof internals.getActiveSelectionText !== "function") return undefined;
		return new TranscriptCopy(internals, scrollView, registers, new VimEngine(new Registers(NULL_CLIPBOARD)));
	}

	private constructor(tui: AltScreenInternals, scrollView: ScrollViewInternals, registers: Registers, engine: VimEngine) {
		this.tui = tui;
		this.scrollView = scrollView;
		this.registers = registers;
		this.engine = engine;
		this.refresh();
		// Start on the last visible row, like tmux copy mode.
		const bottom = Math.min(this.engine.lines.length - 1, scrollView.scrollTop + scrollView.viewportHeight - 1);
		this.engine.cursor = { line: Math.max(0, bottom), col: 0 };
		this.show();
	}

	get visual(): boolean {
		return this.engine.mode !== "normal";
	}

	get modeLabel(): string {
		return this.engine.mode === "visual" ? "-- COPY VISUAL --" : this.engine.mode === "visual-line" ? "-- COPY V-LINE --" : "-- COPY --";
	}

	close(): void {
		this.tui.resetTextSelection();
		this.tui.requestRender();
	}

	/** Reload the rendered rows (they change while a reply streams in). */
	private refresh(): void {
		const lines: string[] = [];
		for (let row = 0; row < this.scrollView.contentHeight; row++) {
			lines.push(stripTerminalSequences(this.tui.getSelectionSourceLine({ row, col: 0, scrollView: this.scrollView })).trimEnd());
		}
		const cursor = this.engine.cursor;
		this.engine.lines = lines.length > 0 ? lines : [""];
		this.engine.cursor = {
			line: Math.min(cursor.line, this.engine.lines.length - 1),
			col: cursor.col,
		};
	}

	// ---------------------------------------------------------------- keys

	/** Handle one non-grammar key. Returns undefined if the key is not special. */
	handleSpecialKey(token: string): CopyKeyResult | undefined {
		if (token === "<Esc>" || token === "<C-c>") {
			if (!this.visual) return "exit";
			this.engine.exitVisual();
			this.show();
			return "continue";
		}
		if (token === "q" && !this.visual) return "exit";
		const half = Math.max(1, Math.floor(this.scrollView.viewportHeight / 2));
		const page = Math.max(1, this.scrollView.viewportHeight - 2);
		const scroll: Record<string, [view: number, cursor: number]> = {
			"<C-d>": [half, half],
			"<C-u>": [-half, -half],
			"<C-f>": [page, page],
			"<C-b>": [-page, -page],
			"<C-e>": [1, 0],
			"<C-y>": [-1, 0],
		};
		const amount = scroll[token];
		if (!amount) return undefined;
		this.refresh();
		const top = this.scrollView.scrollTop + amount[0];
		this.scrollView.scrollTo(top, { disableFollow: true });
		const last = this.engine.lines.length - 1;
		let line = Math.max(0, Math.min(last, this.engine.cursor.line + amount[1]));
		line = Math.max(this.scrollView.scrollTop, Math.min(this.scrollView.scrollTop + this.scrollView.viewportHeight - 1, line));
		this.engine.cursor = { line, col: this.engine.cursor.col };
		this.show(false);
		return "continue";
	}

	/** Run a parsed Vim command, read-only. */
	runCommand(command: VimCommand): CopyKeyResult {
		this.refresh();
		const visual = this.visual;
		if (!this.isAllowed(command, visual)) {
			this.tui.flash("copy mode is read-only");
			return "continue";
		}
		const isYank = command.operator === "y" || command.key === "Y" || (visual && command.key === "y");
		if (isYank) {
			const range = visual ? this.engine.visualRange() : this.engine.rangeFor(command.key === "Y" ? { ...command, operator: "y", kind: "line", key: "y" } : command);
			if (visual && command.key === "Y" && range) range.linewise = true;
			if (range) this.yank(range, command.register);
			if (visual) this.engine.exitVisual();
			this.show();
			return "continue";
		}
		const result: EngineResult = this.engine.execute(command);
		if (result.failed && result.message) this.tui.flash(result.message);
		this.show();
		if (result.mode === "search-forward" || result.mode === "search-backward") return result.mode;
		return "continue";
	}

	search(pattern: string, forward: boolean): void {
		this.refresh();
		const result = this.engine.search(pattern, forward);
		if (result.failed) this.tui.flash(result.message ?? `E486: Pattern not found: ${pattern}`);
		this.show();
	}

	private isAllowed(command: VimCommand, visual: boolean): boolean {
		if (command.operator) return command.operator === "y";
		if (command.kind === "motion") return true;
		if (visual) return command.kind === "textobject" || VISUAL_ALLOWED.has(command.key);
		return command.kind === "command" && NORMAL_ALLOWED.has(command.key);
	}

	// ------------------------------------------------------- pi selection

	/** Select range with pi's selection, copy it the way pi copies, then put it in the registers. */
	private yank(range: TextRange, register: string | undefined): void {
		this.select(range);
		const text = this.tui.getActiveSelectionText();
		if (!text) {
			this.tui.flash("nothing to yank");
			return;
		}
		this.registers.write(register, { text, linewise: range.linewise ?? false }, "yank");
		this.tui.flash(register && register !== "+" && register !== "*" ? `yanked to "${register}` : "Copied!");
	}

	/** Visible column of string index col on a row. */
	private column(line: number, col: number): number {
		return visibleWidth((this.engine.lines[line] ?? "").slice(0, col));
	}

	private point(pos: Pos, boundary = false): SelectionPoint {
		return { row: pos.line, col: this.column(pos.line, pos.col), scrollView: this.scrollView, boundary };
	}

	private select(range: TextRange): void {
		const { start, end } = range;
		if (range.linewise) {
			this.tui.selectionAnchor = this.point({ line: start.line, col: 0 });
			this.tui.selectionFocus = this.point({ line: end.line, col: (this.engine.lines[end.line] ?? "").length }, true);
		} else {
			this.tui.selectionAnchor = this.point(start);
			this.tui.selectionFocus = this.point(end, true);
		}
	}

	/** Draw the cursor (one-cell selection) or the visual selection, and keep it on screen. */
	private show(scroll = true): void {
		const range = this.engine.visualRange();
		if (range) this.select(range);
		else {
			const { line, col } = this.engine.cursor;
			const text = this.engine.lines[line] ?? "";
			// Empty rows get a one-cell selection that pi draws as nothing; the mode label still shows.
			const next = Math.min(text.length, col + Math.max(1, [...text.slice(col)][0]?.length ?? 1));
			this.select({ start: { line, col }, end: { line, col: next } });
		}
		if (scroll) {
			const { line } = this.engine.cursor;
			const { scrollTop, viewportHeight } = this.scrollView;
			if (line < scrollTop) this.scrollView.scrollTo(line, { disableFollow: true });
			else if (line >= scrollTop + viewportHeight) this.scrollView.scrollTo(line - viewportHeight + 1, { disableFollow: true });
		}
		this.tui.requestRender();
	}
}
