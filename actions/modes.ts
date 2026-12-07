/**
 * Mode switching actions: entering insert mode in its various flavours and
 * opening the ":" command line.
 */

import type { ActionDefinition } from "../core/host.ts";

const KEY_HOME = "\x1b[H";
const KEY_END = "\x1b[F";
const KEY_RIGHT = "\x1b[C";

export const modeActions: Record<string, ActionDefinition> = {
	insert: {
		description: "Insert before the cursor",
		run: ({ editor }) => editor.setMode("insert"),
	},
	append: {
		description: "Insert after the cursor",
		run: ({ editor }) => {
			const { line, col } = editor.getCursor();
			if (col < (editor.getLines()[line] ?? "").length) editor.sendEditorKey(KEY_RIGHT);
			editor.setMode("insert");
		},
	},
	insertLineStart: {
		description: "Insert at the first non-blank of the line",
		run: ({ editor }) => {
			const { line } = editor.getCursor();
			const text = editor.getLines()[line] ?? "";
			editor.setCursor(line, text.length - text.trimStart().length);
			editor.setMode("insert");
		},
	},
	appendLineEnd: {
		description: "Insert at the end of the line",
		run: ({ editor }) => {
			editor.sendEditorKey(KEY_END);
			editor.setMode("insert");
		},
	},
	openLineBelow: {
		description: "Open a new line below and insert",
		run: ({ editor }) => {
			editor.sendEditorKey(KEY_END);
			editor.newline();
			editor.setMode("insert");
		},
	},
	openLineAbove: {
		description: "Open a new line above and insert",
		run: ({ editor }) => {
			const { line } = editor.getCursor();
			editor.sendEditorKey(KEY_HOME);
			editor.newline();
			editor.setCursor(line, 0);
			editor.setMode("insert");
		},
	},
	normal: {
		description: "Go to normal mode",
		run: ({ editor }) => editor.setMode("normal"),
	},
	commandLine: {
		description: "Open the : command line",
		run: ({ editor }) => editor.setMode("command-line"),
	},
};
