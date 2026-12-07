/**
 * Copy mode entry (modes/copy.ts) and :yank last.
 */

import type { ActionDefinition } from "../core/host.ts";

/** Text blocks of the last assistant message on the current branch. */
function lastAssistantText(entries: readonly unknown[]): string | undefined {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as { type?: string; message?: { role?: string; content?: unknown } };
		if (entry.type !== "message" || entry.message?.role !== "assistant") continue;
		const content = entry.message.content;
		if (typeof content === "string") return content;
		if (!Array.isArray(content)) continue;
		const text = content
			.filter((b: { type?: string }) => b.type === "text")
			.map((b: { text?: string }) => b.text ?? "")
			.join("\n\n");
		if (text.trim()) return text;
	}
	return undefined;
}

export const copyActions: Record<string, ActionDefinition> = {
	enterCopyMode: {
		description: "Vim keys over the rendered transcript; yanks copy like pi's mouse selection",
		run: ({ editor, notify }) => {
			if (!editor.enterCopyMode()) notify('vim-mode: copy mode needs "tuiMode": "fullscreen"', "warning");
		},
	},
	yankLastMessage: {
		description: "Yank the last assistant message (raw markdown)",
		run: ({ ctx, registers, notify }) => {
			const text = ctx ? lastAssistantText(ctx.sessionManager.getBranch()) : undefined;
			if (!text) return notify("vim-mode: no assistant message yet", "warning");
			registers.write(undefined, { text, linewise: false }, "yank");
			notify("vim-mode: last assistant message yanked to clipboard", "info");
		},
	},
};
