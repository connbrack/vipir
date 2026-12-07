/**
 * Prompt actions that are not part of the Vim grammar (core/parser.ts handles
 * motions, operators and text objects): newline, submit, history, ...
 */

import type { ActionDefinition } from "../core/host.ts";

export const editActions: Record<string, ActionDefinition> = {
	newline: {
		description: "New line (Enter still accepts an open autocomplete item)",
		run: ({ editor }) => {
			if (editor.isShowingAutocomplete()) editor.passThrough("\r");
			else editor.newline();
		},
	},
	deleteToLineStart: { description: "Delete to line start", run: ({ editor }) => editor.deleteToLineStart() },
	clearPrompt: { description: "Clear the prompt", run: ({ editor }) => editor.setText("") },
	submit: {
		description: "Submit the prompt (steers the agent if it is running)",
		run: ({ editor }) => editor.submit(),
	},
	historyPrevious: { description: "Previous prompt from history", run: ({ editor }) => editor.historyPrevious() },
	historyNext: { description: "Next prompt from history", run: ({ editor }) => editor.historyNext() },
	noop: { description: "Do nothing (used to disable a key)", run: () => {} },
};
