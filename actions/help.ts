/**
 * :help / :maps — list active bindings and ":" commands.
 */

import { BINDING_MODES } from "../config/schema.ts";
import type { ActionDefinition } from "../core/host.ts";
import { buildCommandTable } from "../commands/registry.ts";

export const helpActions: Record<string, ActionDefinition> = {
	showHelp: {
		description: "List bindings and : commands",
		run: ({ config, notify }) => {
			const current = config.current;
			const lines: string[] = [`vim-mode  leader=${current.leader}  escape=${current.escapeSequence ?? "(off)"}`];
			for (const mode of BINDING_MODES) {
				const entries = Object.entries(current.bindings[mode]).filter(([, t]) => t !== null);
				if (entries.length === 0) continue;
				lines.push("", `${mode}:`);
				for (const [lhs, target] of entries) lines.push(`  ${lhs.padEnd(12)} ${target}`);
			}
			lines.push("", "commands:");
			const seen = new Set<string>();
			for (const { spec, target } of buildCommandTable(current.commands).values()) {
				if (seen.has(spec.name)) continue;
				seen.add(spec.name);
				const names = [spec.name, ...(spec.aliases ?? [])].map((n) => `:${n}`).join(" ");
				lines.push(`  ${`${names} ${spec.usage ?? ""}`.trim().padEnd(28)} ${spec.description}${target ? `  (${target})` : ""}`);
			}
			notify(lines.join("\n"), "info");
		},
	},
};
