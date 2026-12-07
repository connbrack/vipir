/**
 * Transcript scrolling (normal mode). Needs pi's fullscreen tuiMode.
 */

import type { ActionContext, ActionDefinition } from "../core/host.ts";

let warnedUnavailable = false;

function scroll(context: ActionContext, amount: Parameters<ActionContext["editor"]["scrollTranscript"]>[0]): void {
	if (context.editor.scrollTranscript(amount) || warnedUnavailable) return;
	warnedUnavailable = true;
	context.notify('vim-mode: transcript scrolling needs "tuiMode": "fullscreen"', "warning");
}

export const scrollActions: Record<string, ActionDefinition> = {
	scrollHalfPageUp: { description: "Scroll transcript up half a page", run: (c) => scroll(c, "-halfPage") },
	scrollHalfPageDown: { description: "Scroll transcript down half a page", run: (c) => scroll(c, "halfPage") },
	scrollPageUp: { description: "Scroll transcript up a page", run: (c) => scroll(c, "-page") },
	scrollPageDown: { description: "Scroll transcript down a page", run: (c) => scroll(c, "page") },
	scrollLineUp: { description: "Scroll transcript up a line", run: (c) => scroll(c, -1) },
	scrollLineDown: { description: "Scroll transcript down a line", run: (c) => scroll(c, 1) },
};
