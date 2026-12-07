/**
 * Vim registers with the system clipboard as the unnamed register
 * (like Vim's clipboard=unnamedplus).
 *
 *   ""  unnamed: reads and writes the system clipboard
 *   "+  "*  system clipboard
 *   "0  last yank        "1-"9  delete history (multi-line deletes)
 *   "-  last small delete      "a-"z  named ("A-"Z append)
 *   "_  black hole: nothing is stored
 */

export interface RegisterValue {
	text: string;
	linewise: boolean;
}

/** System clipboard access. Implemented in actions/clipboard.ts; a fake in tests. */
export interface Clipboard {
	write(text: string): void;
	read(): string | undefined;
}

export class Registers {
	private readonly store = new Map<string, RegisterValue>();
	/** What vim-mode last put on the clipboard, to recover the linewise flag on paste. */
	private lastClipboard: RegisterValue | undefined;

	private readonly clipboard: Clipboard;

	constructor(clipboard: Clipboard) {
		this.clipboard = clipboard;
	}

	/**
	 * Store text from a yank or delete.
	 * @param name register name from a "x prefix, or undefined for the unnamed register.
	 */
	write(name: string | undefined, value: RegisterValue, kind: "yank" | "delete"): void {
		if (name === "_") return;
		if (name && /^[a-z]$/.test(name)) this.store.set(name, value);
		else if (name && /^[A-Z]$/.test(name)) {
			const lower = name.toLowerCase();
			const old = this.store.get(lower);
			this.store.set(lower, old ? { text: `${old.text}${old.linewise || value.linewise ? "\n" : ""}${value.text}`, linewise: old.linewise || value.linewise } : value);
		}

		if (kind === "yank") this.store.set("0", value);
		else if (value.linewise || value.text.includes("\n")) {
			for (let i = 9; i > 1; i--) {
				const previous = this.store.get(String(i - 1));
				if (previous) this.store.set(String(i), previous);
			}
			this.store.set("1", value);
		} else this.store.set("-", value);

		// Unnamed register (and explicit + / *) go to the system clipboard. Named registers stay private.
		if (!name || name === "+" || name === "*" || name === '"') {
			this.store.set('"', value);
			this.lastClipboard = value;
			this.clipboard.write(value.text);
		}
	}

	read(name: string | undefined): RegisterValue | undefined {
		if (!name || name === '"' || name === "+" || name === "*") {
			const text = this.clipboard.read();
			if (text === undefined) return this.store.get('"');
			if (this.lastClipboard && this.lastClipboard.text === text) return this.lastClipboard;
			// Text copied outside pi: treat a trailing newline as a whole-line paste.
			return text.endsWith("\n") ? { text: text.slice(0, -1), linewise: true } : { text, linewise: false };
		}
		if (name === "_") return undefined;
		return this.store.get(name.toLowerCase());
	}
}
