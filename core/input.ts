/**
 * Raw terminal input to Vim tokens, using pi-tui's key parser.
 * Kept apart from keys.ts so the pure notation code has no pi-tui dependency.
 */

import { decodeKittyPrintable, parseKey } from "@earendil-works/pi-tui";
import { isPrintableToken, keyIdToVim } from "./keys.ts";

/** Convert raw terminal input to a Vim token, or "" if it is not a key we understand. */
export function toToken(data: string): string {
	const id = parseKey(data);
	if (id) return keyIdToVim(id);
	const printable = decodeKittyPrintable(data) ?? data;
	return isPrintableToken(printable) ? printable : "";
}
