/**
 * Normal/visual-mode command grammar:
 *
 *   ["x] [count] operator [count] (motion | text-object | operator-again)
 *   ["x] [count] motion
 *   ["x] [count] command [char]
 *
 * CommandParser collects tokens until they form a complete command, then
 * returns it as a VimCommand for core/engine.ts. Pure, no side effects.
 */

import { CHAR_MOTIONS, MOTIONS } from "./motions.ts";
import { isTextObjectKey } from "./textobjects.ts";

export interface VimCommand {
	count?: number;
	register?: string;
	/** d c y > < g~ gu gU */
	operator?: string;
	kind: "motion" | "textobject" | "line" | "command";
	/** Motion key ("w", "gg"), text object ("iw"), or command key ("x", "p", "gJ"). */
	key: string;
	/** Character argument for f/F/t/T/r. */
	char?: string;
}

export type ParseResult = { status: "pending" } | { status: "invalid" } | { status: "complete"; command: VimCommand };

export const OPERATORS = new Set(["d", "c", "y", ">", "<lt>", "g~", "gu", "gU"]);

/** Normal-mode commands that are not motions or operators. */
const NORMAL_COMMANDS = new Set([
	"x", "X", "D", "C", "Y", "s", "S", "~", "J", "gJ", "p", "P", "u", "<C-r>", ".",
	"i", "a", "I", "A", "o", "O", "gi", "gI", "v", "V", "gv", "*", "#", "/", "?", "<C-a>", "<C-x>",
]);

/** Extra commands in visual mode (operators apply to the selection directly). */
const VISUAL_COMMANDS = new Set([
	"x", "X", "D", "C", "Y", "s", "S", "R", "~", "u", "U", "J", "gJ", "p", "P", "o", "O", "v", "V", "*", "#",
]);

const COMMANDS_WITH_CHAR = new Set(["r"]);

/** Which key repeats an operator to act on whole lines: dd, yy, >>, g~~, gUU, guu ... */
function isLineRepeat(operator: string, key: string): boolean {
	if (key === operator) return true;
	return (operator === "g~" && key === "~") || (operator === "gu" && key === "u") || (operator === "gU" && key === "U");
}

const REGISTER_NAME = /^[a-zA-Z0-9"+*_\-]$/;

export function parseTokens(tokens: readonly string[], visual: boolean): ParseResult {
	let i = 0;
	const pending: ParseResult = { status: "pending" };
	const invalid: ParseResult = { status: "invalid" };

	const readCount = (): number | undefined => {
		let digits = "";
		while (i < tokens.length && /^[0-9]$/.test(tokens[i]!) && (digits !== "" || tokens[i] !== "0")) digits += tokens[i++];
		return digits ? Math.min(Number(digits), 99999) : undefined;
	};
	/** A key, joining "g" prefixes ("g" + "g" = "gg"). Undefined means more input is needed. */
	const readKey = (): string | undefined => {
		const first = tokens[i];
		if (first === undefined) return undefined;
		if (first === "g") {
			const second = tokens[i + 1];
			if (second === undefined) return undefined;
			i += 2;
			return `g${second}`;
		}
		i++;
		return first;
	};

	let register: string | undefined;
	let count = readCount();
	if (tokens[i] === '"') {
		const name = tokens[i + 1];
		if (name === undefined) return pending;
		if (!REGISTER_NAME.test(name)) return invalid;
		register = name;
		i += 2;
		const second = readCount();
		if (second !== undefined) count = (count ?? 1) * second;
	}

	const key = readKey();
	if (key === undefined) return pending;
	const done = (command: Omit<VimCommand, "count" | "register">): ParseResult => ({
		status: "complete",
		command: { ...command, count, register },
	});
	const withChar = (command: Omit<VimCommand, "count" | "register" | "char">): ParseResult => {
		const char = tokens[i];
		if (char === undefined) return pending;
		return done({ ...command, char: char === "<Space>" ? " " : char === "<lt>" ? "<" : char });
	};

	if (OPERATORS.has(key)) {
		if (visual) return done({ kind: "command", key });
		const operator = key;
		const second = readCount();
		if (second !== undefined) count = (count ?? 1) * second;
		const target = readKey();
		if (target === undefined) return pending;
		if (isLineRepeat(operator, target) || (operator.startsWith("g") && target === operator)) {
			return done({ operator, kind: "line", key: target });
		}
		if (target === "i" || target === "a") {
			const object = tokens[i];
			if (object === undefined) return pending;
			return isTextObjectKey(object) ? done({ operator, kind: "textobject", key: target + object }) : invalid;
		}
		if (MOTIONS[target]) return CHAR_MOTIONS.has(target) ? withChar({ operator, kind: "motion", key: target }) : done({ operator, kind: "motion", key: target });
		return invalid;
	}

	if (visual && (key === "i" || key === "a")) {
		const object = tokens[i];
		if (object === undefined) return pending;
		return isTextObjectKey(object) ? done({ kind: "textobject", key: key + object }) : invalid;
	}
	if (MOTIONS[key]) return CHAR_MOTIONS.has(key) ? withChar({ kind: "motion", key }) : done({ kind: "motion", key });
	if (COMMANDS_WITH_CHAR.has(key)) return withChar({ kind: "command", key });
	if ((visual ? VISUAL_COMMANDS : NORMAL_COMMANDS).has(key)) return done({ kind: "command", key });
	return invalid;
}

/** Accumulates tokens until parseTokens() reports a complete or invalid command. */
export class CommandParser {
	private tokens: string[] = [];

	get pendingTokens(): readonly string[] {
		return this.tokens;
	}

	get idle(): boolean {
		return this.tokens.length === 0;
	}

	feed(token: string, visual: boolean): ParseResult {
		this.tokens.push(token);
		const result = parseTokens(this.tokens, visual);
		if (result.status !== "pending") this.tokens = [];
		return result;
	}

	reset(): void {
		this.tokens = [];
	}
}
