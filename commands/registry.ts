/**
 * Every ":" command vim-mode knows about.
 *
 * This file is the single source of truth: tab completion, :help and the
 * dispatcher all read BUILTIN_COMMANDS. To add a command, add one entry here.
 * Users can retarget or remove commands (or add new ones pointing at existing
 * targets) through "commands" in ~/.pi/agent/vim-mode.json.
 *
 * A command either has a `target` (see targets/dispatch.ts; any ":" arguments
 * are appended to pi:/ targets) or a `run` function for custom argument handling.
 */

import type { ActionContext } from "../core/host.ts";
import { runMap, runSet, SET_OPTIONS } from "./options.ts";
import { BINDING_MODES, type TargetMap } from "../config/schema.ts";

export interface CommandSpec {
	name: string;
	aliases?: string[];
	description: string;
	/** Shown in :help, e.g. "[name]". */
	usage?: string;
	target?: string;
	run?: (args: string, context: ActionContext) => void;
	/** Argument completions for the given prefix. */
	completeArgs?: (prefix: string, context: ActionContext) => string[];
}

const startsWith = (prefix: string) => (item: string) => item.startsWith(prefix);

export const BUILTIN_COMMANDS: CommandSpec[] = [
	{ name: "q", aliases: ["quit"], description: "Quit pi if the prompt is empty", target: "vim:quitIfEmpty" },
	{ name: "q!", aliases: ["quit!", "qa!", "qall!"], description: "Quit pi, discarding the prompt", target: "vim:quitForce" },
	{ name: "w", aliases: ["write"], description: "Submit the prompt", target: "vim:submit" },
	{ name: "wq", aliases: ["x"], description: "Submit, then quit after the reply", target: "vim:submitThenQuit" },
	{ name: "e!", description: "Clear the prompt", target: "vim:clearPrompt" },
	{ name: "new", aliases: ["enew"], description: "New pi session", target: "pi:/new" },
	{
		name: "model",
		usage: "[name]",
		description: "Select a model",
		target: "pi:/model",
		completeArgs: (prefix, { ctx }) =>
			(ctx?.modelRegistry.getAvailable() ?? []).map((m) => `${m.provider}/${m.id}`).filter(startsWith(prefix)),
	},
	{ name: "compact", description: "Compact the session", target: "pi:/compact" },
	{ name: "tree", description: "Session tree", target: "pi:/tree" },
	{ name: "resume", description: "Resume a session", target: "pi:/resume" },
	{ name: "copy", description: "Copy mode: browse and yank the raw session", target: "vim:enterCopyMode" },
	{
		name: "yank",
		usage: "last",
		description: "Yank the last assistant message",
		target: "vim:yankLastMessage",
		completeArgs: (prefix) => ["last"].filter(startsWith(prefix)),
	},
	{ name: "abort", aliases: ["stop"], description: "Stop the running agent", target: "vim:abortAgent" },
	{
		name: "set",
		usage: "[option]",
		description: "Change a vim-mode option for this session",
		run: runSet,
		completeArgs: (prefix) => SET_OPTIONS.filter(startsWith(prefix)),
	},
	{
		name: "map",
		usage: "<mode> <lhs> <target>",
		description: "Add a key binding for this session",
		run: runMap,
		completeArgs: (prefix) => (prefix.includes(" ") ? [] : [...BINDING_MODES].filter(startsWith(prefix))),
	},
	{ name: "reload", description: "Reload vim-mode config", target: "vim:reloadConfig" },
	{ name: "help", aliases: ["maps", "commands"], description: "List bindings and commands", target: "vim:showHelp" },
];

/**
 * pi built-in slash commands. pi.getCommands() does not return these, so they
 * are listed here for ":" completion of the pi:/ fallback.
 */
export const PI_BUILTIN_SLASH_COMMANDS = [
	"compact", "copy", "export", "fork", "hotkeys", "login", "logout", "model", "name", "new",
	"reload", "resume", "scoped-models", "session", "settings", "share", "tree",
];

export interface ResolvedCommand {
	spec: CommandSpec;
	/** Effective target after user overrides (undefined for run-based commands). */
	target?: string;
}

/**
 * Build the effective command table: built-ins, then user overrides.
 * Returns a map from every name and alias to its command.
 */
export function buildCommandTable(userCommands: TargetMap): Map<string, ResolvedCommand> {
	const table = new Map<string, ResolvedCommand>();
	for (const spec of BUILTIN_COMMANDS) {
		const entry: ResolvedCommand = { spec, target: spec.target };
		for (const name of [spec.name, ...(spec.aliases ?? [])]) table.set(name, entry);
	}
	for (const [name, target] of Object.entries(userCommands)) {
		if (target === null) {
			table.delete(name);
			continue;
		}
		const existing = table.get(name);
		if (existing) table.set(name, { spec: { ...existing.spec, run: undefined }, target });
		else table.set(name, { spec: { name, description: `User command: ${target}`, target }, target });
	}
	return table;
}

export interface ParsedCommandLine {
	kind: "command" | "line" | "shell" | "empty";
	name: string;
	args: string;
}

/** Split ":" input into command name and arguments. */
export function parseCommandLine(input: string): ParsedCommandLine {
	const text = input.trim();
	if (!text) return { kind: "empty", name: "", args: "" };
	if (/^\d+$/.test(text)) return { kind: "line", name: text, args: "" };
	if (text.startsWith("!")) return { kind: "shell", name: "!", args: text.slice(1).trim() };
	const match = text.match(/^([A-Za-z][\w:.-]*!?)\s*(.*)$/s);
	if (!match) return { kind: "command", name: text, args: "" };
	return { kind: "command", name: match[1]!, args: match[2] ?? "" };
}
