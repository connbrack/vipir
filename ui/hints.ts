/**
 * Which-key style popup: shown when a key sequence is pending for timeoutMs.
 */

import type { Continuation } from "../core/keymap.ts";

export const HINT_WIDGET_ID = "vim-mode-hints";

export function formatHints(prefix: string, continuations: Continuation[]): string[] {
	if (continuations.length === 0) return [];
	const width = Math.max(...continuations.map((c) => c.keys.length));
	return [`${prefix} …`, ...continuations.map((c) => `  ${c.keys.padEnd(width)}  ${c.target}`)];
}
