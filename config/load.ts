/**
 * Config loading.
 *
 * Layers, later wins:
 *   1. config/default.json            (ships with the extension)
 *   2. ~/.pi/agent/vim-mode.json      (user overrides, optional)
 *   3. session overrides              (:set and :map, lost on restart)
 *
 * Problems never throw: they are collected in `errors` and the bad parts are
 * skipped, so pi keeps working with the defaults.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { emptyConfig, mergeConfig, type PartialVimConfig, validateConfig, type VimConfig } from "./schema.ts";

const DEFAULT_PATH = join(dirname(fileURLToPath(import.meta.url)), "default.json");
export const USER_CONFIG_PATH = join(homedir(), ".pi", "agent", "vim-mode.json");

function readLayer(path: string, label: string, required: boolean): { config: PartialVimConfig; errors: string[] } {
	if (!existsSync(path)) return { config: {}, errors: required ? [`${label}: file not found (${path})`] : [] };
	try {
		return validateConfig(JSON.parse(readFileSync(path, "utf8")), label);
	} catch (error) {
		return { config: {}, errors: [`${label}: ${(error as Error).message}`] };
	}
}

export class ConfigStore {
	private fileConfig: VimConfig = emptyConfig();
	private session: PartialVimConfig = {};
	private merged: VimConfig = emptyConfig();
	private listeners = new Set<() => void>();
	errors: string[] = [];

	constructor() {
		this.reload();
	}

	get current(): VimConfig {
		return this.merged;
	}

	/** Re-read both files. Session overrides are kept. */
	reload(): string[] {
		const defaults = readLayer(DEFAULT_PATH, "default.json", true);
		const user = readLayer(USER_CONFIG_PATH, "vim-mode.json", false);
		this.errors = [...defaults.errors, ...user.errors];
		this.fileConfig = mergeConfig(mergeConfig(emptyConfig(), defaults.config), user.config);
		this.rebuild();
		return this.errors;
	}

	/** Apply a session-only change (used by :set and :map). */
	setSession(change: PartialVimConfig): void {
		const bindings = { ...this.session.bindings };
		for (const [mode, map] of Object.entries(change.bindings ?? {})) {
			bindings[mode as keyof typeof bindings] = { ...bindings[mode as keyof typeof bindings], ...map };
		}
		this.session = {
			...this.session,
			...change,
			bindings,
			commands: { ...this.session.commands, ...change.commands },
		};
		this.rebuild();
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private rebuild(): void {
		this.merged = mergeConfig(this.fileConfig, this.session);
		for (const listener of this.listeners) listener();
	}
}
