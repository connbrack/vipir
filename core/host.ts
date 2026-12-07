/**
 * The interfaces actions are written against.
 *
 * Actions never touch pi or the editor class directly. They get an
 * ActionContext, which keeps them small and readable, and lets the editor
 * internals change without rewriting every action.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ConfigStore } from "../config/load.ts";
import type { Registers } from "./registers.ts";

export type Mode = "insert" | "normal" | "visual" | "visual-line" | "command-line" | "search" | "copy";

/** Prompt-editor operations, implemented by VimEditor. */
export interface EditorOps {
	readonly mode: Mode;
	setMode(mode: Mode): void;
	/** Enter copy mode over the rendered transcript. Returns false outside fullscreen. */
	enterCopyMode(): boolean;

	getText(): string;
	setText(text: string): void;
	insertText(text: string): void;
	getCursor(): { line: number; col: number };
	setCursor(line: number, col: number): void;
	getLines(): string[];

	/** Send a key straight to pi's base text editor (no app shortcuts). */
	sendEditorKey(data: string): void;
	/** Hand a key to pi as if vim-mode did not exist (app shortcuts included). */
	passThrough(data: string): void;

	isShowingAutocomplete(): boolean;
	newline(): void;
	submit(): void;
	/** Submit text through pi's normal prompt path, keeping the current draft. */
	submitText(text: string): void;
	historyPrevious(): void;
	historyNext(): void;
	deleteToLineStart(): void;

	/** Scroll the transcript. Returns false when scrolling is unavailable (regular tuiMode). */
	scrollTranscript(lines: number | "halfPage" | "-halfPage" | "page" | "-page"): boolean;

	/** Pi action handlers registered on the editor (app.* ids). */
	runPiAction(id: string): boolean;
}

export interface ActionContext {
	editor: EditorOps;
	pi: ExtensionAPI;
	/** Latest pi context. Undefined only before the first session starts. */
	ctx: ExtensionContext | undefined;
	config: ConfigStore;
	registers: Registers;
	/** Argument text, set when called from a ":" command. */
	args: string;
	notify(message: string, level?: "info" | "warning" | "error"): void;
}

export interface ActionDefinition {
	description: string;
	run(context: ActionContext): void | Promise<void>;
}
