/**
 * The ":" command line (also used for "/" and "?" search): a one-line input
 * with history and wildmenu completion.
 *
 * It only edits text and reports what the user did. Running the command is
 * the editor's job (see VimEditor.executeCommandLine).
 */

import { CURSOR_MARKER, renderFakeCursor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { isPrintableToken, tokenToChar } from "../core/keys.ts";

export type CommandLineResult = { kind: "continue" } | { kind: "cancel" } | { kind: "execute"; text: string };

interface Wildmenu {
	items: string[];
	/** -1 shows the original text. */
	index: number;
	original: string;
}

const HISTORY_LIMIT = 100;

export class CommandLine {
	text = "";
	private cursor = 0;
	private readonly history: string[] = [];
	private historyIndex = -1;
	private historyDraft = "";
	private wildmenu: Wildmenu | undefined;

	/** @param complete full command-line strings the given text can complete to. */
	private readonly complete: (text: string) => string[];

	constructor(complete: (text: string) => string[]) {
		this.complete = complete;
	}

	/** ":" for commands, "/" or "?" for search. */
	prefix = ":";

	open(prefix = ":"): void {
		this.prefix = prefix;
		this.text = "";
		this.cursor = 0;
		this.historyIndex = -1;
		this.wildmenu = undefined;
	}

	insert(text: string): void {
		const clean = text.replace(/[\r\n]+/g, " ");
		this.text = this.text.slice(0, this.cursor) + clean + this.text.slice(this.cursor);
		this.cursor += clean.length;
	}

	handleKey(token: string): CommandLineResult {
		if (token !== "<Tab>" && token !== "<S-Tab>") this.wildmenu = undefined;
		switch (token) {
			case "<Esc>":
			case "<C-c>":
				return { kind: "cancel" };
			case "<CR>": {
				const text = this.text.trim();
				if (text) {
					const existing = this.history.indexOf(text);
					if (existing !== -1) this.history.splice(existing, 1);
					this.history.unshift(text);
					this.history.length = Math.min(this.history.length, HISTORY_LIMIT);
				}
				return { kind: "execute", text };
			}
			case "<BS>":
			case "<C-h>":
				if (this.text.length === 0) return { kind: "cancel" };
				if (this.cursor > 0) {
					this.text = this.text.slice(0, this.cursor - 1) + this.text.slice(this.cursor);
					this.cursor--;
				}
				break;
			case "<Del>":
				this.text = this.text.slice(0, this.cursor) + this.text.slice(this.cursor + 1);
				break;
			case "<Left>":
				this.cursor = Math.max(0, this.cursor - 1);
				break;
			case "<Right>":
				this.cursor = Math.min(this.text.length, this.cursor + 1);
				break;
			case "<Home>":
			case "<C-b>":
				this.cursor = 0;
				break;
			case "<End>":
			case "<C-e>":
				this.cursor = this.text.length;
				break;
			case "<C-u>":
				this.text = this.text.slice(this.cursor);
				this.cursor = 0;
				break;
			case "<C-w>": {
				const before = this.text.slice(0, this.cursor).replace(/\S*\s*$/, "");
				this.text = before + this.text.slice(this.cursor);
				this.cursor = before.length;
				break;
			}
			case "<Up>":
			case "<C-p>":
				this.browseHistory(1);
				break;
			case "<Down>":
			case "<C-n>":
				this.browseHistory(-1);
				break;
			case "<Tab>":
				this.cycleCompletion(1);
				break;
			case "<S-Tab>":
				this.cycleCompletion(-1);
				break;
			default:
				if (isPrintableToken(token)) this.insert(tokenToChar(token));
		}
		return { kind: "continue" };
	}

	private browseHistory(direction: 1 | -1): void {
		const next = this.historyIndex + direction;
		if (next < -1 || next >= this.history.length) return;
		if (this.historyIndex === -1) this.historyDraft = this.text;
		this.historyIndex = next;
		this.text = next === -1 ? this.historyDraft : this.history[next]!;
		this.cursor = this.text.length;
	}

	private cycleCompletion(direction: 1 | -1): void {
		if (!this.wildmenu) {
			const items = this.complete(this.text.slice(0, this.cursor));
			if (items.length === 0) return;
			this.wildmenu = { items, index: -1, original: this.text };
		}
		const menu = this.wildmenu;
		const count = menu.items.length + 1; // +1 for the original text
		menu.index = ((menu.index + 1 + direction + count) % count) - 1;
		this.text = menu.index === -1 ? menu.original : menu.items[menu.index]!;
		this.cursor = this.text.length;
		// A single match is final: a following <Tab> starts completing its arguments.
		if (menu.items.length === 1) this.wildmenu = undefined;
	}

	/** Lines to draw below the prompt editor: optional wildmenu, then the prefix and text. */
	render(width: number, focused: boolean): string[] {
		const lines: string[] = [];
		if (this.wildmenu) {
			const parts = this.wildmenu.items.map((item, i) => {
				const label = item.includes(" ") ? item.slice(item.lastIndexOf(" ") + 1) : item;
				return i === this.wildmenu!.index ? `\x1b[7m${label}\x1b[27m` : label;
			});
			lines.push(truncateToWidth(parts.join("  "), width));
		}
		const before = this.text.slice(0, this.cursor);
		const under = this.text[this.cursor] ?? " ";
		const after = this.text.slice(this.cursor + 1);
		const marker = focused ? CURSOR_MARKER : "";
		const line = `${this.prefix}${before}${marker}${renderFakeCursor(under)}${after}`;
		lines.push(visibleWidth(line) > width ? truncateToWidth(line, width) : line);
		return lines;
	}
}
