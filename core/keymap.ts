/**
 * Keymap and sequence resolution.
 *
 * Keymap: built from one mode's bindings ({ "<leader>y": "vim:enterCopyMode" }).
 * It knows which token sequences are complete mappings and which are prefixes
 * of longer ones.
 *
 * SequenceResolver: fed one token at a time. Tells the caller to run a target,
 * to wait for more keys, or that nothing matched. Timeouts are driven by the
 * caller (see VimEditor), which calls timeout() after timeoutMs of silence.
 */

import { parseKeySequence } from "./keys.ts";

export interface Continuation {
	/** Remaining keys after the current prefix, in Vim notation. */
	keys: string;
	target: string;
}

export interface LookupResult {
	exact?: string;
	isPrefix: boolean;
}

/** Joined token list. Unambiguous because a literal "<" is always "<lt>". */
function joinTokens(tokens: string[]): string {
	return tokens.join("");
}

export class Keymap {
	private readonly exact = new Map<string, string>();
	private readonly sequences: { tokens: string[]; target: string }[] = [];
	private readonly prefixes = new Set<string>();

	/**
	 * @param bindings lhs (Vim notation) to target. null entries are skipped.
	 * @param leaderTokens what "<leader>" expands to.
	 */
	constructor(bindings: Record<string, string | null>, leaderTokens: string[]) {
		for (const [lhs, target] of Object.entries(bindings)) {
			if (target === null) continue;
			const tokens = parseKeySequence(lhs).flatMap((t) => (t === "<leader>" ? leaderTokens : [t]));
			if (tokens.length === 0) continue;
			this.exact.set(joinTokens(tokens), target);
			this.sequences.push({ tokens, target });
			for (let i = 1; i < tokens.length; i++) this.prefixes.add(joinTokens(tokens.slice(0, i)));
		}
	}

	lookup(tokens: string[]): LookupResult {
		const key = joinTokens(tokens);
		return { exact: this.exact.get(key), isPrefix: this.prefixes.has(key) };
	}

	/** Mappings that start with prefix, for the which-key hint popup. */
	continuations(prefix: string[]): Continuation[] {
		const result: Continuation[] = [];
		for (const { tokens, target } of this.sequences) {
			if (tokens.length <= prefix.length) continue;
			if (!prefix.every((t, i) => tokens[i] === t)) continue;
			result.push({ keys: tokens.slice(prefix.length).join(""), target });
		}
		return result.sort((a, b) => a.keys.localeCompare(b.keys));
	}
}

export type Resolution =
	/** Run target. replay holds tokens that still need processing afterwards. */
	| { kind: "run"; target: string; replay: string[] }
	/** Waiting for more keys. */
	| { kind: "pending" }
	/** Nothing matched. tokens are the keys that were consumed without effect. */
	| { kind: "none"; tokens: string[] };

export class SequenceResolver {
	private pending: string[] = [];

	private readonly getKeymap: () => Keymap;

	constructor(getKeymap: () => Keymap) {
		this.getKeymap = getKeymap;
	}

	get pendingTokens(): readonly string[] {
		return this.pending;
	}

	feed(token: string): Resolution {
		const keymap = this.getKeymap();
		const previous = this.pending;
		const sequence = [...previous, token];
		const match = keymap.lookup(sequence);

		if (match.isPrefix) {
			this.pending = sequence;
			return { kind: "pending" };
		}
		this.pending = [];
		if (match.exact) return { kind: "run", target: match.exact, replay: [] };

		// Like Vim: if the keys typed so far were a full mapping on their own,
		// run it and then process the new key normally.
		if (previous.length > 0) {
			const earlier = keymap.lookup(previous).exact;
			if (earlier) return { kind: "run", target: earlier, replay: [token] };
		}
		return { kind: "none", tokens: sequence };
	}

	/**
	 * Called after timeoutMs with no new key.
	 * Runs the pending sequence if it is a full mapping, otherwise asks for hints
	 * (the pending prefix is kept so the user can still finish it).
	 */
	timeout(): { kind: "run"; target: string } | { kind: "hint"; prefix: string[] } | undefined {
		if (this.pending.length === 0) return undefined;
		const exact = this.getKeymap().lookup(this.pending).exact;
		if (exact) {
			this.pending = [];
			return { kind: "run", target: exact };
		}
		return { kind: "hint", prefix: [...this.pending] };
	}

	cancel(): void {
		this.pending = [];
	}
}
