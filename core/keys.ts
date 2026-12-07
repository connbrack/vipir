/**
 * Key notation helpers.
 *
 * Everything inside vim-mode talks in Vim key notation tokens:
 *   single characters ("j", "J", ":"), and bracketed names ("<Space>", "<Esc>",
 *   "<CR>", "<C-u>", "<S-Tab>", "<leader>", "<lt>").
 *
 * pi-tui's parseKey() gives ids like "ctrl+u" or "space"; keyIdToVim() turns
 * those into tokens. parseKeySequence() turns a config string such as
 * "<leader>y" or "jj" into tokens. Both produce the same canonical spelling, so
 * the two sides can be compared with plain string equality.
 */

/** Canonical names for special keys, keyed by lower-case alias. */
const SPECIAL_NAMES: Record<string, string> = {
	space: "Space",
	esc: "Esc",
	escape: "Esc",
	cr: "CR",
	enter: "CR",
	return: "CR",
	tab: "Tab",
	bs: "BS",
	backspace: "BS",
	del: "Del",
	delete: "Del",
	up: "Up",
	down: "Down",
	left: "Left",
	right: "Right",
	home: "Home",
	end: "End",
	pageup: "PageUp",
	pagedown: "PageDown",
	insert: "Insert",
	leader: "leader",
	lt: "lt",
};

/** Vim modifier prefix, keyed by pi modifier name. */
const PI_MODIFIERS: Record<string, string> = {
	ctrl: "C",
	alt: "M",
	shift: "S",
	super: "D",
};

/** Vim modifier prefixes accepted in config files (A- is an alias of M-). */
const VIM_MODIFIERS: Record<string, string> = { c: "C", m: "M", a: "M", s: "S", d: "D" };

/** Fixed modifier order so "<C-S-x>" and "<S-C-x>" compare equal. */
const MODIFIER_ORDER = ["C", "M", "S", "D"];

function canonicalKeyName(name: string): string {
	const special = SPECIAL_NAMES[name.toLowerCase()];
	return special ?? name;
}

function buildToken(modifiers: string[], name: string): string {
	const key = canonicalKeyName(name);
	if (modifiers.length === 0) {
		if (key === "<") return "<lt>";
		return key.length === 1 ? key : `<${key}>`;
	}
	const sorted = [...new Set(modifiers)].sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
	// Vim treats <C-U> and <C-u> as the same key.
	const base = key.length === 1 && sorted.includes("C") ? key.toLowerCase() : key;
	return `<${sorted.join("-")}-${base}>`;
}

/**
 * Convert a pi-tui key id ("ctrl+u", "space", "J", "shift+tab") to a Vim token.
 */
export function keyIdToVim(id: string): string {
	// "ctrl++" style ids would split badly; handle a trailing "+" key explicitly.
	const parts = id.endsWith("++") ? [...id.slice(0, -2).split("+"), "+"] : id.split("+");
	const name = parts.pop() ?? id;
	const modifiers = parts.map((m) => PI_MODIFIERS[m] ?? m.toUpperCase());
	return buildToken(modifiers, name);
}

/**
 * Split a key sequence written in Vim notation into canonical tokens.
 * Example: "<leader>y" gives ["<leader>", "y"]; "<c-U>" gives ["<C-u>"].
 * A "<" that does not start a valid <...> name is a literal "<lt>".
 */
export function parseKeySequence(sequence: string): string[] {
	const tokens: string[] = [];
	let i = 0;
	while (i < sequence.length) {
		const ch = sequence[i]!;
		if (ch === "<") {
			const close = sequence.indexOf(">", i + 1);
			const inner = close > i ? sequence.slice(i + 1, close) : "";
			if (inner && /^[A-Za-z0-9-]+$/.test(inner)) {
				const pieces = inner.split("-");
				const name = pieces.pop()!;
				const modifiers = pieces.map((m) => VIM_MODIFIERS[m.toLowerCase()]).filter((m): m is string => !!m);
				if (name && modifiers.length === pieces.length) {
					tokens.push(buildToken(modifiers, name));
					i = close + 1;
					continue;
				}
			}
			tokens.push("<lt>");
			i++;
			continue;
		}
		tokens.push(ch === " " ? "<Space>" : ch);
		i++;
	}
	return tokens;
}

/** True for tokens that type a visible character (no modifiers, no special key). */
export function isPrintableToken(token: string): boolean {
	if (token === "<Space>" || token === "<lt>") return true;
	// Bare characters, including multi-code-unit ones such as emoji.
	return token.length > 0 && !token.startsWith("<") && !/[\x00-\x1f\x7f]/.test(token);
}

/** The character a printable token types. */
export function tokenToChar(token: string): string {
	if (token === "<Space>") return " ";
	if (token === "<lt>") return "<";
	return token;
}
