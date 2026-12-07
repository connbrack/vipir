/**
 * Resolve and run binding/command targets.
 *
 *   vim:<action>    built-in action from actions/registry.ts
 *   pi:/<command>   pi slash command (built-in or extension), args appended
 *   pi-key:<id>     pi app action registered on the editor, e.g. app.tools.expand
 *   submit:<text>   send text as a prompt
 *   insert:<text>   insert text into the prompt
 *   seq:[...]       JSON array of targets, run in order
 */

import { ACTIONS } from "../actions/registry.ts";
import type { ActionContext } from "../core/host.ts";

export type ParsedTarget =
	| { kind: "vim"; value: string }
	| { kind: "pi"; value: string }
	| { kind: "pi-key"; value: string }
	| { kind: "submit"; value: string }
	| { kind: "insert"; value: string }
	| { kind: "seq"; value: string[] };

/** Parse a target string. Returns an error message instead of throwing. */
export function parseTarget(target: string): ParsedTarget | { error: string } {
	const colon = target.indexOf(":");
	if (colon === -1) return { error: `missing prefix in "${target}"` };
	const kind = target.slice(0, colon);
	const value = target.slice(colon + 1);
	switch (kind) {
		case "vim":
			return ACTIONS[value] ? { kind, value } : { error: `unknown action "vim:${value}"` };
		case "pi":
			return value.startsWith("/") && value.length > 1 ? { kind, value } : { error: `pi: target must start with "/" (${target})` };
		case "pi-key":
		case "submit":
		case "insert":
			return { kind, value };
		case "seq": {
			try {
				const list: unknown = JSON.parse(value);
				if (Array.isArray(list) && list.every((t) => typeof t === "string")) {
					for (const item of list) {
						const parsed = parseTarget(item);
						if ("error" in parsed) return parsed;
					}
					return { kind, value: list };
				}
			} catch {
				// fall through
			}
			return { error: `seq: value must be a JSON array of target strings (${target})` };
		}
		default:
			return { error: `unknown target prefix "${kind}:" in "${target}"` };
	}
}

export async function runTarget(target: string, context: ActionContext): Promise<void> {
	const parsed = parseTarget(target);
	if ("error" in parsed) {
		context.notify(`vim-mode: ${parsed.error}`, "error");
		return;
	}
	switch (parsed.kind) {
		case "vim":
			await ACTIONS[parsed.value]!.run(context);
			return;
		case "pi":
			context.editor.submitText(context.args.trim() ? `${parsed.value} ${context.args.trim()}` : parsed.value);
			return;
		case "pi-key":
			if (!context.editor.runPiAction(parsed.value)) context.notify(`vim-mode: pi action "${parsed.value}" not available`, "warning");
			return;
		case "submit":
			if (context.ctx && !context.ctx.isIdle()) context.pi.sendUserMessage(parsed.value, { deliverAs: "steer" });
			else context.pi.sendUserMessage(parsed.value);
			return;
		case "insert":
			context.editor.insertText(parsed.value);
			return;
		case "seq":
			for (const item of parsed.value) await runTarget(item, context);
			return;
	}
}
