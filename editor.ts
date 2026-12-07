/**
 * VimEditor: pi's prompt editor with vim modes.
 *
 * Input flow:  terminal data  ->  Vim token (core/keys.ts)  ->  per-mode handler.
 *   insert              typing goes to pi's editor; Esc / escapeSequence leave
 *   normal, visual(-line)
 *                       1. config bindings (leader keys, ":", <C-u>, ...) via Keymap
 *                       2. otherwise the Vim grammar: CommandParser -> VimEngine
 *   command-line        the ":" line (modes/command-line.ts)
 *   search              the "/" and "?" line (same component)
 *
 * The engine (core/engine.ts) works on a copy of the prompt text; after each
 * command the result is written back into pi's editor state.
 *
 * Every key vim-mode handles is consumed here, so pi's own shortcuts for the
 * same key never run. Keys vim-mode does not use are passed to pi unchanged.
 *
 * Talks to pi's base Editor through a few private members (state, submitValue,
 * navigateHistory, ...). They are reached through `internals` so the coupling
 * is in one place; re-check them when upgrading pi.
 */

import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	Editor,
	isKeyRelease,
	isViewportTUI,
	sliceByColumn,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { completeCommandLine } from "./commands/complete.ts";
import { buildCommandTable, parseCommandLine, PI_BUILTIN_SLASH_COMMANDS } from "./commands/registry.ts";
import type { ConfigStore } from "./config/load.ts";
import { type EngineResult, VimEngine } from "./core/engine.ts";
import type { ActionContext, EditorOps, Mode } from "./core/host.ts";
import { toToken } from "./core/input.ts";
import { isPrintableToken, parseKeySequence, tokenToChar } from "./core/keys.ts";
import { Keymap, SequenceResolver } from "./core/keymap.ts";
import { CommandParser, type VimCommand } from "./core/parser.ts";
import type { Registers } from "./core/registers.ts";
import { lineAt } from "./core/text.ts";
import { CommandLine } from "./modes/command-line.ts";
import { type CopyKeyResult, TranscriptCopy } from "./modes/copy.ts";
import { runTarget } from "./targets/dispatch.ts";
import { formatHints, HINT_WIDGET_ID } from "./ui/hints.ts";
import { cursorShapeFor, modeLabel, writeCursorShape } from "./ui/mode-indicator.ts";

type CustomEditorArgs = ConstructorParameters<typeof CustomEditor>;

export interface VimEditorDeps {
	pi: ExtensionAPI;
	config: ConfigStore;
	registers: Registers;
	getCtx(): ExtensionContext | undefined;
	/** True when pi shows the terminal cursor (showHardwareCursor), so shape changes are visible. */
	hardwareCursor: boolean;
	onModeChange(mode: Mode): void;
}

/** Private members of pi-tui's Editor that vim-mode relies on (pi 1.7.0). */
interface EditorInternals {
	state: { lines: string[]; cursorLine: number; cursorCol: number };
	preferredVisualCol: number | null;
	isInPaste: boolean;
	lastWidth: number;
	scrollOffset: number;
	renderedVisibleLineCount: number;
	buildVisualLineMap(width: number): { logicalLine: number; startCol: number; length: number }[];
	exitHistoryBrowsing(): void;
	submitValue(): void;
	addNewLine(): void;
	navigateHistory(direction: -1 | 1): void;
	deleteToStartOfLine(): void;
}

/** One key typed in insert mode, kept so "." and counts (3ix) can replay it. */
interface InsertKey {
	token: string;
	data: string;
}

const BRACKETED_PASTE_START = "\x1b[200~";
const BRACKETED_PASTE_END = "\x1b[201~";
const KEY_BACKSPACE = "\x7f";
const REVERSE_ON = "\x1b[7m";
const REVERSE_OFF = "\x1b[27m";

function isVisual(mode: Mode): boolean {
	return mode === "visual" || mode === "visual-line";
}

export class VimEditor extends CustomEditor implements EditorOps {
	mode: Mode = "insert";

	private readonly deps: VimEditorDeps;
	private readonly engine: VimEngine;
	private readonly parser = new CommandParser();
	private readonly commandLine: CommandLine;
	private readonly searchLine: CommandLine;
	private searchForward = true;
	/** Active copy mode, or undefined. Search started from copy mode returns to it. */
	private copy: TranscriptCopy | undefined;
	private readonly resolver: SequenceResolver;
	private sequenceTimer: ReturnType<typeof setTimeout> | undefined;
	private hintsVisible = false;

	/** Progress through config.escapeSequence ("jj") while in insert mode. */
	private escapeProgress = 0;
	private escapeLastKeyAt = 0;
	/** Insert-mode <C-r> waits for a register name. */
	private awaitingRegister = false;

	/** Keys typed in the current insert session, and how often to repeat them (3ix). */
	private insertKeys: InsertKey[] = [];
	private insertRepeat = 1;
	/** A change command whose insert session is still open. */
	private pendingChange: VimCommand | undefined;
	/** Last change, for ".". */
	private lastChange: { command: VimCommand; insertKeys: InsertKey[] } | undefined;
	private replaying = false;

	/** Keymaps are rebuilt whenever the config object changes. */
	private keymapCache: { source: unknown; normal: Keymap; insert: Keymap; visual: Keymap } | undefined;

	constructor(tui: CustomEditorArgs[0], theme: CustomEditorArgs[1], keybindings: CustomEditorArgs[2], deps: VimEditorDeps) {
		super(tui, theme, keybindings);
		this.deps = deps;
		this.engine = new VimEngine(deps.registers);
		this.resolver = new SequenceResolver(() => (isVisual(this.mode) ? this.keymaps().visual : this.keymaps().normal));
		this.commandLine = new CommandLine((text) => completeCommandLine(text, this.completionSources()));
		this.searchLine = new CommandLine(() => []);
		this.engine.beginInsert();
		this.applyModeSideEffects();
	}

	// ---------------------------------------------------------------- input

	override handleInput(data: string): void {
		if (isKeyRelease(data)) return;

		if (data.includes(BRACKETED_PASTE_START) || this.internals.isInPaste) {
			this.handlePastedInput(data);
			return;
		}

		const token = toToken(data);
		switch (this.mode) {
			case "insert":
				this.handleInsertKey(token, data);
				break;
			case "normal":
			case "visual":
			case "visual-line":
				this.handleNormalKey(token, data);
				break;
			case "command-line":
				this.handleLineKey(this.commandLine, token, (text) => this.executeCommandLine(text));
				break;
			case "search":
				this.handleLineKey(this.searchLine, token, (text) => this.executeSearch(text));
				break;
			case "copy":
				this.handleCopyKey(token);
				break;
		}
	}

	/** Pasted text is always text, never vim keys. */
	private handlePastedInput(data: string): void {
		const line = this.mode === "command-line" ? this.commandLine : this.mode === "search" ? this.searchLine : undefined;
		if (line) {
			line.insert(data.replace(BRACKETED_PASTE_START, "").replace(BRACKETED_PASTE_END, ""));
			this.tui.requestRender();
			return;
		}
		super.handleInput(data);
	}

	// ---------------------------------------------------------- insert mode

	private handleInsertKey(token: string, data: string): void {
		if (token === "<Esc>") {
			// Close an open autocomplete menu as well as leaving insert mode.
			if (this.isShowingAutocomplete()) super.handleInput(data);
			this.leaveInsertMode();
			return;
		}
		if (token === "<C-c>") return;

		if (this.awaitingRegister) {
			this.awaitingRegister = false;
			const value = isPrintableToken(token) ? this.deps.registers.read(tokenToChar(token)) : undefined;
			if (value) this.insertText(value.linewise ? `${value.text}\n` : value.text);
			return;
		}
		if (token === "<C-r>") {
			this.awaitingRegister = true;
			return;
		}

		if (!this.replaying) this.insertKeys.push({ token, data });
		const target = this.keymaps().insert.lookup([token]).exact;
		if (target) {
			void this.run(target);
			return;
		}
		if (isPrintableToken(token) && !this.replaying) {
			this.typeWithEscapeSequence(token, data);
			return;
		}
		super.handleInput(data);
	}

	/**
	 * Type a character, watching for escapeSequence ("jj").
	 * Characters appear immediately; when the sequence completes in time the
	 * already-typed part is deleted and the editor goes to normal mode.
	 */
	private typeWithEscapeSequence(token: string, data: string): void {
		const { escapeSequence, escapeTimeoutMs } = this.deps.config.current;
		const sequence = escapeSequence ? parseKeySequence(escapeSequence) : [];
		const now = Date.now();
		const inTime = this.escapeProgress === 0 || now - this.escapeLastKeyAt <= escapeTimeoutMs;

		if (sequence.length > 0 && token === sequence[this.escapeProgress] && inTime) {
			this.escapeProgress++;
			this.escapeLastKeyAt = now;
			if (this.escapeProgress === sequence.length) {
				for (let i = 0; i < sequence.length - 1; i++) this.sendEditorKey(KEY_BACKSPACE);
				// The escape keys are not part of what "." repeats.
				this.insertKeys.splice(this.insertKeys.length - sequence.length, sequence.length);
				this.leaveInsertMode();
				return;
			}
			super.handleInput(data);
			return;
		}
		this.escapeProgress = sequence.length > 0 && token === sequence[0] ? 1 : 0;
		this.escapeLastKeyAt = now;
		super.handleInput(data);
	}

	private enterInsert(repeat: number): void {
		this.insertKeys = [];
		this.insertRepeat = Math.max(1, repeat);
		this.setMode("insert");
	}

	private leaveInsertMode(): void {
		// 3ix<Esc> types the text two more times.
		const keys = [...this.insertKeys];
		const repeat = this.insertRepeat;
		this.insertRepeat = 1;
		if (repeat > 1) {
			const wasReplaying = this.replaying;
			this.replaying = true;
			for (let i = 1; i < repeat; i++) for (const key of keys) this.handleInsertKey(key.token, key.data);
			this.replaying = wasReplaying;
		}

		this.syncEngine();
		this.engine.endInsert();
		if (this.pendingChange) {
			this.lastChange = { command: this.pendingChange, insertKeys: keys };
			this.pendingChange = undefined;
		}
		// Like Vim, the cursor steps back onto the last typed character.
		const { line, col } = this.getCursor();
		if (col > 0) this.setCursor(line, col - 1);
		this.setMode("normal");
	}

	// ------------------------------------------------- normal / visual mode

	private handleNormalKey(token: string, data: string): void {
		this.clearSequenceTimer();
		this.hideHints();

		if (token === "<Esc>" || token === "<C-c>") {
			const wasPending = !this.parser.idle || this.resolver.pendingTokens.length > 0;
			this.parser.reset();
			this.resolver.cancel();
			if (!wasPending && isVisual(this.mode) && token === "<Esc>") this.setMode("normal");
			this.tui.requestRender();
			return;
		}
		if (!token) {
			super.handleInput(data);
			return;
		}

		// 1. Config bindings, unless a Vim command is half typed ("d" then "<Space>").
		if (this.parser.idle && this.tryKeymap(token)) {
			this.tui.requestRender();
			return;
		}

		// 2. The Vim grammar.
		const wasIdle = this.parser.idle;
		const result = this.parser.feed(token, isVisual(this.mode));
		if (result.status === "complete") this.runCommand(result.command);
		else if (result.status === "invalid" && wasIdle && !isPrintableToken(token)) {
			// Unbound special keys (Tab, function keys, ...) still reach pi.
			super.handleInput(data);
		}
		this.tui.requestRender();
	}

	/** Feed the config keymap. Returns false if the key is not part of any binding. */
	private tryKeymap(token: string): boolean {
		const keymap = isVisual(this.mode) ? this.keymaps().visual : this.keymaps().normal;
		const sequence = [...this.resolver.pendingTokens, token];
		const lookup = keymap.lookup(sequence);
		if (this.resolver.pendingTokens.length === 0 && !lookup.exact && !lookup.isPrefix) return false;

		const result = this.resolver.feed(token);
		if (result.kind === "run") {
			void this.run(result.target).then(() => {
				for (const replay of result.replay) this.handleNormalKey(replay, "");
			});
		} else if (result.kind === "pending") {
			this.startSequenceTimer();
		}
		// kind "none": a dead-end sequence such as "<Space>z" is dropped, like Vim does.
		return true;
	}

	/** Run one parsed Vim command through the engine and apply the result. */
	private runCommand(command: VimCommand): void {
		if (command.kind === "command" && command.key === ".") {
			this.repeatLastChange(command.count);
			return;
		}
		this.syncEngine();
		const result = this.engine.execute(command);
		this.applyEngine();
		this.handleEngineResult(result, command);
	}

	private handleEngineResult(result: EngineResult, command?: VimCommand): void {
		if (result.failed && result.message) this.notify(result.message, "error");
		if (command && result.repeatable && !this.replaying) {
			if (result.mode === "insert") this.pendingChange = command;
			else this.lastChange = { command, insertKeys: [] };
		}
		switch (result.mode) {
			case "insert":
				this.enterInsert(result.insertCount ?? 1);
				break;
			case "search-forward":
			case "search-backward":
				this.searchForward = result.mode === "search-forward";
				this.setMode("search");
				break;
			case "normal":
			case "visual":
			case "visual-line":
				if (result.mode !== this.mode) this.setMode(result.mode);
				break;
		}
	}

	private repeatLastChange(count: number | undefined): void {
		const change = this.lastChange;
		if (!change) return;
		this.replaying = true;
		try {
			this.runCommand(count === undefined ? change.command : { ...change.command, count });
			if (this.mode === "insert") {
				for (const key of change.insertKeys) this.handleInsertKey(key.token, key.data);
				this.insertKeys = [...change.insertKeys];
				this.leaveInsertMode();
			}
		} finally {
			this.replaying = false;
		}
	}

	// ------------------------------------------------------------ copy mode

	enterCopyMode(): boolean {
		const copy = TranscriptCopy.open(this.tui, this.deps.registers);
		if (!copy) return false;
		this.copy = copy;
		this.setMode("copy");
		return true;
	}

	private handleCopyKey(token: string): void {
		const copy = this.copy;
		if (!copy) return this.setMode("normal");
		let result: CopyKeyResult | undefined;
		if (this.parser.idle) result = copy.handleSpecialKey(token);
		if (result === undefined) {
			if (token === "<Esc>" || token === "<C-c>") {
				this.parser.reset();
				result = "continue";
			} else {
				const parsed = this.parser.feed(token, copy.visual);
				result = parsed.status === "complete" ? copy.runCommand(parsed.command) : "continue";
			}
		}
		if (result === "exit") this.setMode("normal");
		else if (result === "search-forward" || result === "search-backward") {
			this.searchForward = result === "search-forward";
			this.setMode("search");
		}
		this.invalidate();
		this.tui.requestRender();
	}

	// --------------------------------------------------- ":" and "/" lines

	private handleLineKey(line: CommandLine, token: string, execute: (text: string) => void): void {
		const result = line.handleKey(token);
		const back = line === this.searchLine && this.copy ? "copy" : "normal";
		if (result.kind === "cancel") this.setMode(back);
		if (result.kind === "execute") {
			this.setMode(back);
			execute(result.text);
		}
		this.tui.requestRender();
	}

	private executeSearch(pattern: string): void {
		if (this.copy) return this.copy.search(pattern, this.searchForward);
		this.syncEngine();
		const result = this.engine.search(pattern, this.searchForward);
		this.applyEngine();
		if (result.failed) this.notify(result.message ?? `E486: Pattern not found: ${pattern || this.engine.lastSearch?.pattern}`, "error");
	}

	private executeCommandLine(text: string): void {
		const parsed = parseCommandLine(text);
		switch (parsed.kind) {
			case "empty":
				return;
			case "line":
				this.setCursor(Number(parsed.name) - 1, 0);
				return;
			case "shell":
				if (parsed.args) this.submitText(`!${parsed.args}`);
				return;
		}

		const command = buildCommandTable(this.deps.config.current.commands).get(parsed.name);
		if (command) {
			const context = this.actionContext(parsed.args);
			if (command.target) void runTarget(command.target, context);
			else command.spec.run?.(parsed.args, context);
			return;
		}
		// Fallback: any pi slash command, e.g. ":settings" runs "/settings".
		if (this.piCommandNames().includes(parsed.name)) {
			this.submitText(`/${parsed.name}${parsed.args ? ` ${parsed.args}` : ""}`);
			return;
		}
		this.notify(`E492: Not an editor command: ${text}`, "error");
	}

	private piCommandNames(): string[] {
		return [...PI_BUILTIN_SLASH_COMMANDS, ...this.deps.pi.getCommands().map((c) => c.name)];
	}

	private completionSources() {
		const table = buildCommandTable(this.deps.config.current.commands);
		return {
			commandNames: [...table.keys(), ...this.piCommandNames()],
			completeArgs: (name: string, prefix: string) => table.get(name)?.spec.completeArgs?.(prefix, this.actionContext(prefix)),
		};
	}

	// ---------------------------------------------------- sequences / hints

	private startSequenceTimer(): void {
		this.sequenceTimer = setTimeout(() => {
			this.sequenceTimer = undefined;
			const result = this.resolver.timeout();
			if (result?.kind === "run") void this.run(result.target);
			if (result?.kind === "hint") this.showHints(result.prefix);
			this.tui.requestRender();
		}, this.deps.config.current.timeoutMs);
	}

	private clearSequenceTimer(): void {
		if (this.sequenceTimer) clearTimeout(this.sequenceTimer);
		this.sequenceTimer = undefined;
	}

	private showHints(prefix: string[]): void {
		const keymap = isVisual(this.mode) ? this.keymaps().visual : this.keymaps().normal;
		const lines = formatHints(prefix.join(""), keymap.continuations(prefix));
		if (lines.length === 0) return;
		this.deps.getCtx()?.ui.setWidget(HINT_WIDGET_ID, lines);
		this.hintsVisible = true;
	}

	private hideHints(): void {
		if (!this.hintsVisible) return;
		this.deps.getCtx()?.ui.setWidget(HINT_WIDGET_ID, undefined);
		this.hintsVisible = false;
	}

	// ------------------------------------------------------------- helpers

	private run(target: string): Promise<void> {
		return runTarget(target, this.actionContext(""));
	}

	private actionContext(args: string): ActionContext {
		return {
			editor: this,
			pi: this.deps.pi,
			ctx: this.deps.getCtx(),
			config: this.deps.config,
			args,
			registers: this.deps.registers,
			notify: (message, level) => this.notify(message, level),
		};
	}

	private notify(message: string, level: "info" | "warning" | "error" = "info"): void {
		this.deps.getCtx()?.ui.notify(message, level);
	}

	private keymaps(): { normal: Keymap; insert: Keymap; visual: Keymap } {
		const config = this.deps.config.current;
		if (this.keymapCache?.source !== config) {
			const leader = parseKeySequence(config.leader);
			this.keymapCache = {
				source: config,
				normal: new Keymap(config.bindings.normal, leader),
				insert: new Keymap(config.bindings.insert, leader),
				visual: new Keymap(config.bindings.visual, leader),
			};
		}
		return this.keymapCache;
	}

	private get internals(): EditorInternals {
		return this as unknown as EditorInternals;
	}

	/** Copy the prompt text and cursor into the engine. */
	private syncEngine(): void {
		const { line, col } = this.getCursor();
		this.engine.load(this.getLines(), { line, col });
	}

	/** Write the engine's text and cursor back into pi's editor. */
	private applyEngine(): void {
		const state = this.internals.state;
		const changed = state.lines.join("\n") !== this.engine.lines.join("\n");
		state.lines = [...this.engine.lines];
		state.cursorLine = this.engine.cursor.line;
		state.cursorCol = this.engine.cursor.col;
		this.internals.preferredVisualCol = null;
		if (changed) {
			this.internals.exitHistoryBrowsing();
			this.onChange?.(this.getText());
		}
		this.invalidate();
		this.tui.requestRender();
	}

	// --------------------------------------------------------------- modes

	setMode(mode: Mode): void {
		const previous = this.mode;
		if (previous === mode) return;
		// Leaving visual by Esc or ":" (operators already closed the selection themselves).
		if (isVisual(previous) && !isVisual(mode) && this.engine.mode !== "normal") {
			this.syncEngine();
			this.engine.exitVisual();
			this.applyEngine();
		}
		// Leave copy mode, except for a "/" search started from it.
		const inCopy = (m: Mode) => m === "copy" || m === "search";
		if (this.copy && inCopy(previous) && !inCopy(mode)) {
			this.copy.close();
			this.copy = undefined;
		}
		if (mode === "command-line") this.commandLine.open(":");
		if (mode === "search") this.searchLine.open(this.searchForward ? "/" : "?");
		if (mode === "insert") {
			this.syncEngine();
			this.engine.beginInsert();
		}
		this.mode = mode;
		this.parser.reset();
		this.resolver.cancel();
		this.clearSequenceTimer();
		this.hideHints();
		this.escapeProgress = 0;
		this.awaitingRegister = false;
		this.applyModeSideEffects();
		this.invalidate();
		this.tui.requestRender();
	}

	private applyModeSideEffects(): void {
		this.deps.onModeChange(this.mode);
		if (this.deps.hardwareCursor) writeCursorShape(cursorShapeFor(this.mode));
	}

	// --------------------------------------------------------------- render

	override render(width: number): string[] {
		const line = this.mode === "command-line" ? this.commandLine : this.mode === "search" ? this.searchLine : undefined;
		if (!line) {
			const lines = super.render(width);
			return isVisual(this.mode) ? this.highlightSelection([...lines], width) : lines;
		}
		// The ":" / "/" line owns the cursor; hide the prompt's cursor while it is open.
		const focused = this.focused;
		this.focused = false;
		const lines = [...super.render(width)];
		this.focused = focused;
		return [...lines, ...line.render(width, focused)];
	}

	/** Reverse-video the visual selection on the rendered prompt lines. */
	private highlightSelection(lines: string[], width: number): string[] {
		this.syncEngine();
		const range = this.engine.visualRange();
		if (!range) return lines;
		const internals = this.internals;
		const map = internals.buildVisualLineMap(internals.lastWidth);
		const padding = Math.min(this.getPaddingX(), Math.max(0, Math.floor((width - 1) / 2)));
		const text = this.getLines();

		for (let row = 0; row < internals.renderedVisibleLineCount; row++) {
			const visual = map[internals.scrollOffset + row];
			const rendered = lines[row + 1]; // row 0 is the top border
			if (!visual || rendered === undefined) continue;
			const logical = visual.logicalLine;
			if (logical < range.start.line || logical > range.end.line) continue;

			const content = lineAt(text, logical);
			const lineEnd = content.length;
			const segmentEnd = visual.startCol + visual.length;
			const isLastSegment = segmentEnd >= lineEnd;
			let from: number;
			let to: number;
			if (range.linewise) {
				from = 0;
				to = lineEnd + 1;
			} else {
				from = logical === range.start.line ? range.start.col : 0;
				// Selections continuing onto the next line include the line break (one cell).
				to = logical === range.end.line ? range.end.col : lineEnd + 1;
			}
			const a = Math.max(from, visual.startCol);
			const b = Math.min(to, isLastSegment ? lineEnd + 1 : segmentEnd);
			if (b <= a) continue;

			const startColumn = padding + visibleWidth(content.slice(visual.startCol, a));
			const extraCell = b > lineEnd ? 1 : 0;
			const endColumn = padding + visibleWidth(content.slice(visual.startCol, Math.min(b, lineEnd))) + extraCell;
			const middle = sliceByColumn(rendered, startColumn, endColumn - startColumn).replace(/\x1b\[(?:27|0)?m/g, "");
			lines[row + 1] =
				sliceByColumn(rendered, 0, startColumn) +
				REVERSE_ON +
				middle.padEnd(middle.length + Math.max(0, endColumn - startColumn - visibleWidth(middle)), " ") +
				REVERSE_OFF +
				sliceByColumn(rendered, endColumn, Math.max(0, width - endColumn));
		}
		return lines;
	}

	protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
		const border = super.renderBottomBorder(width, hiddenLineCount);
		const pending = [...this.resolver.pendingTokens, ...this.parser.pendingTokens].join("");
		const name = this.mode === "copy" && this.copy ? this.copy.modeLabel : modeLabel(this.mode);
		const label = ` ${pending ? `${pending}  ` : ""}${name} `;
		if (visibleWidth(border) < visibleWidth(label) + 4) return border;
		return truncateToWidth(border, width - visibleWidth(label), "") + this.borderColor(label);
	}

	// ------------------------------------------------ EditorOps for actions

	setCursor(line: number, col: number): void {
		const state = this.internals.state;
		state.cursorLine = Math.max(0, Math.min(line, state.lines.length - 1));
		state.cursorCol = Math.max(0, Math.min(col, (state.lines[state.cursorLine] ?? "").length));
		this.internals.preferredVisualCol = null;
		this.tui.requestRender();
	}

	insertText(text: string): void {
		this.insertTextAtCursor(text);
	}

	sendEditorKey(data: string): void {
		Editor.prototype.handleInput.call(this, data);
	}

	passThrough(data: string): void {
		super.handleInput(data);
	}

	newline(): void {
		this.internals.addNewLine();
	}

	submit(): void {
		this.internals.submitValue();
		this.engine.resetHistory();
		this.setMode("insert");
	}

	submitText(text: string): void {
		const draft = this.getText();
		this.setText(text);
		this.internals.submitValue();
		// Put the user's unfinished prompt back once pi has handled the command.
		if (draft) setTimeout(() => this.getText() === "" && this.setText(draft), 0);
	}

	historyPrevious(): void {
		this.internals.navigateHistory(-1);
	}

	historyNext(): void {
		this.internals.navigateHistory(1);
	}

	deleteToLineStart(): void {
		this.internals.deleteToStartOfLine();
	}

	scrollTranscript(amount: number | "halfPage" | "-halfPage" | "page" | "-page"): boolean {
		const tui = this.tui as unknown as {
			scrollBy?(lines: number): void;
			getPrimaryScrollView?(): { viewportHeight: number };
		};
		if (!isViewportTUI(this.tui) || typeof tui.scrollBy !== "function") return false;
		const height = tui.getPrimaryScrollView?.().viewportHeight ?? 20;
		const lines =
			typeof amount === "number"
				? amount
				: { halfPage: 1, "-halfPage": -1, page: 1, "-page": -1 }[amount] *
					(amount.endsWith("halfPage") ? Math.max(1, Math.floor(height / 2)) : Math.max(1, height - 2));
		tui.scrollBy(lines);
		this.tui.requestRender();
		return true;
	}

	runPiAction(id: string): boolean {
		const handler = this.actionHandlers.get(id as never);
		if (!handler) return false;
		handler();
		return true;
	}
}
