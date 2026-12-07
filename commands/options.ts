/**
 * :set and :map. Both change the session layer only (gone after restart).
 */

import { BINDING_MODES, type BindingMode } from "../config/schema.ts";
import type { ActionContext } from "../core/host.ts";

/** Options :set understands, used for tab completion too. */
export const SET_OPTIONS = ["leader=", "jj", "nojj", "escape=", "timeoutlen=", "escapetimeout="];

export function runSet(args: string, { config, notify }: ActionContext): void {
	const option = args.trim();
	if (!option) {
		const c = config.current;
		notify(
			`leader=${c.leader} timeoutlen=${c.timeoutMs} escape=${c.escapeSequence ?? "(off)"} escapetimeout=${c.escapeTimeoutMs}`,
			"info",
		);
		return;
	}
	const [name, value] = option.split("=", 2) as [string, string | undefined];
	const number = Number(value);
	switch (name) {
		case "leader":
			if (value) return config.setSession({ leader: value });
			break;
		case "jj":
			return config.setSession({ escapeSequence: "jj" });
		case "nojj":
			return config.setSession({ escapeSequence: null });
		case "escape":
			return config.setSession({ escapeSequence: value || null });
		case "timeoutlen":
			if (value && number >= 0) return config.setSession({ timeoutMs: number });
			break;
		case "escapetimeout":
			if (value && number >= 0) return config.setSession({ escapeTimeoutMs: number });
			break;
	}
	notify(`E518: Unknown option: ${option}`, "error");
}

export function runMap(args: string, { config, notify }: ActionContext): void {
	const match = args.trim().match(/^(\S+)\s+(\S+)\s+(.+)$/);
	if (!match) return notify("Usage: :map <mode> <lhs> <target>", "error");
	const [, mode, lhs, target] = match as unknown as [string, string, string, string];
	if (!(BINDING_MODES as readonly string[]).includes(mode)) {
		return notify(`vim-mode: unknown mode "${mode}" (expected ${BINDING_MODES.join(", ")})`, "error");
	}
	config.setSession({ bindings: { [mode as BindingMode]: { [lhs]: target.trim() } } });
	notify(`vim-mode: mapped ${mode} ${lhs} to ${target.trim()} (this session)`, "info");
}
