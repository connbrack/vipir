/**
 * Actions that act on pi itself: quitting, stopping the agent, config reload
 * and help.
 */

import type { ActionContext, ActionDefinition } from "../core/host.ts";

function quit({ ctx, notify }: ActionContext): void {
	if (!ctx) return notify("vim-mode: no active session", "error");
	ctx.shutdown();
}

export const sessionActions: Record<string, ActionDefinition> = {
	quitIfEmpty: {
		description: "Quit pi if the prompt is empty",
		run: (context) => {
			if (context.editor.getText().trim().length > 0) {
				context.notify("E37: buffer not empty (add ! to override)", "error");
				return;
			}
			quit(context);
		},
	},
	quitForce: {
		description: "Quit pi, discarding the prompt",
		run: (context) => {
			context.editor.setText("");
			quit(context);
		},
	},
	submitThenQuit: {
		description: "Submit the prompt, then quit once the agent is idle",
		run: (context) => {
			if (context.editor.getText().trim().length > 0) context.editor.submit();
			// pi defers shutdown until the agent is idle in interactive mode.
			quit(context);
		},
	},
	abortAgent: {
		description: "Stop the running agent",
		run: ({ ctx, notify }) => {
			if (!ctx) return;
			if (ctx.isIdle()) notify("vim-mode: agent is not running", "info");
			else ctx.abort();
		},
	},
	reloadConfig: {
		description: "Reload vim-mode config files",
		run: ({ config, notify }) => {
			// Problems are reported by the config change listener in index.ts.
			if (config.reload().length === 0) notify("vim-mode: config reloaded", "info");
		},
	},
};
