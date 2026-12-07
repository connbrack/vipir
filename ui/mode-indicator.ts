/**
 * Mode label (editor border + footer status) and terminal cursor shape.
 */

import type { Mode } from "../core/host.ts";

const LABELS: Record<Mode, string> = {
	insert: "-- INSERT --",
	normal: "-- NORMAL --",
	visual: "-- VISUAL --",
	"visual-line": "-- VISUAL LINE --",
	"command-line": "-- COMMAND --",
	search: "-- SEARCH --",
	copy: "-- COPY --",
};

export function modeLabel(mode: Mode): string {
	return LABELS[mode];
}

/** DECSCUSR sequences. Steady bar for typing modes, steady block otherwise. */
const CURSOR_BAR = "\x1b[6 q";
const CURSOR_BLOCK = "\x1b[2 q";
const CURSOR_DEFAULT = "\x1b[0 q";

export function cursorShapeFor(mode: Mode): string {
	return mode === "insert" || mode === "command-line" || mode === "search" ? CURSOR_BAR : CURSOR_BLOCK;
}

export function writeCursorShape(sequence: string): void {
	process.stdout.write(sequence);
}

export function resetCursorShape(): void {
	writeCursorShape(CURSOR_DEFAULT);
}
