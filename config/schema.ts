/**
 * Config types, merging and validation.
 *
 * Pure functions only (no file access), so they can be unit tested.
 * File reading lives in load.ts.
 */

export const BINDING_MODES = ["normal", "insert", "visual", "copy"] as const;
export type BindingMode = (typeof BINDING_MODES)[number];

/** Binding/command maps. null in a user file removes a default entry. */
export type TargetMap = Record<string, string | null>;

export interface VimConfig {
	/** Key that "<leader>" expands to, in Vim notation. */
	leader: string;
	/** Wait for the next key of a multi-key sequence (Vim 'timeoutlen'). */
	timeoutMs: number;
	/** Extra insert-mode escape, e.g. "jj". null or "" disables it. Esc always works. */
	escapeSequence: string | null;
	/** Max gap between the keys of escapeSequence. */
	escapeTimeoutMs: number;
	bindings: Record<BindingMode, TargetMap>;
	/** ":" command overrides, name to target. Merged over commands/registry.ts. */
	commands: TargetMap;
}

/** Shape of a config file before validation. Every field is optional. */
export type PartialVimConfig = Partial<Omit<VimConfig, "bindings">> & {
	bindings?: Partial<Record<BindingMode, TargetMap>>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Merge two target maps. null values in the override delete the entry. */
function mergeTargetMaps(base: TargetMap, override: TargetMap | undefined): TargetMap {
	const merged: TargetMap = { ...base };
	for (const [key, value] of Object.entries(override ?? {})) {
		if (value === null) delete merged[key];
		else merged[key] = value;
	}
	return merged;
}

/** Layer override on top of base. Later layers win. */
export function mergeConfig(base: VimConfig, override: PartialVimConfig): VimConfig {
	const bindings = {} as Record<BindingMode, TargetMap>;
	for (const mode of BINDING_MODES) bindings[mode] = mergeTargetMaps(base.bindings[mode] ?? {}, override.bindings?.[mode]);
	return {
		leader: override.leader ?? base.leader,
		timeoutMs: override.timeoutMs ?? base.timeoutMs,
		escapeSequence: override.escapeSequence !== undefined ? override.escapeSequence : base.escapeSequence,
		escapeTimeoutMs: override.escapeTimeoutMs ?? base.escapeTimeoutMs,
		bindings,
		commands: mergeTargetMaps(base.commands, override.commands),
	};
}

/**
 * Check an untrusted parsed JSON value. Returns the usable part plus a list of
 * human-readable problems. Invalid fields are dropped, never thrown.
 */
export function validateConfig(raw: unknown, source: string): { config: PartialVimConfig; errors: string[] } {
	const errors: string[] = [];
	const config: PartialVimConfig = {};
	if (!isRecord(raw)) return { config, errors: [`${source}: top level must be an object`] };

	const known = new Set(["$schema", "leader", "timeoutMs", "escapeSequence", "escapeTimeoutMs", "bindings", "commands"]);
	for (const key of Object.keys(raw)) if (!known.has(key)) errors.push(`${source}: unknown field "${key}"`);

	if (raw.leader !== undefined) {
		if (typeof raw.leader === "string" && raw.leader.length > 0) config.leader = raw.leader;
		else errors.push(`${source}: "leader" must be a non-empty string`);
	}
	for (const field of ["timeoutMs", "escapeTimeoutMs"] as const) {
		const value = raw[field];
		if (value === undefined) continue;
		if (typeof value === "number" && value >= 0) config[field] = value;
		else errors.push(`${source}: "${field}" must be a number >= 0`);
	}
	if (raw.escapeSequence !== undefined) {
		if (raw.escapeSequence === null || typeof raw.escapeSequence === "string") config.escapeSequence = raw.escapeSequence;
		else errors.push(`${source}: "escapeSequence" must be a string or null`);
	}

	const readTargetMap = (value: unknown, path: string): TargetMap | undefined => {
		if (!isRecord(value)) {
			errors.push(`${source}: "${path}" must be an object`);
			return undefined;
		}
		const map: TargetMap = {};
		for (const [key, target] of Object.entries(value)) {
			if (target === null || typeof target === "string") map[key] = target;
			else errors.push(`${source}: "${path}.${key}" must be a string or null`);
		}
		return map;
	};

	if (raw.bindings !== undefined) {
		if (isRecord(raw.bindings)) {
			config.bindings = {};
			for (const [mode, map] of Object.entries(raw.bindings)) {
				if (!(BINDING_MODES as readonly string[]).includes(mode)) {
					errors.push(`${source}: unknown binding mode "${mode}" (expected ${BINDING_MODES.join(", ")})`);
					continue;
				}
				const parsed = readTargetMap(map, `bindings.${mode}`);
				if (parsed) config.bindings[mode as BindingMode] = parsed;
			}
		} else errors.push(`${source}: "bindings" must be an object`);
	}
	if (raw.commands !== undefined) {
		const parsed = readTargetMap(raw.commands, "commands");
		if (parsed) config.commands = parsed;
	}
	return { config, errors };
}

/** Empty base used before the default file is layered on. */
export function emptyConfig(): VimConfig {
	return {
		leader: "<Space>",
		timeoutMs: 1000,
		escapeSequence: "jj",
		escapeTimeoutMs: 250,
		bindings: { normal: {}, insert: {}, visual: {}, copy: {} },
		commands: {},
	};
}
