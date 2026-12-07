/**
 * All "vim:<name>" actions, by name.
 *
 * To add an action: write it in the matching actions/*.ts file; it is picked
 * up here automatically. Names must be unique across files.
 */

import type { ActionDefinition } from "../core/host.ts";
import { copyActions } from "./copy.ts";
import { editActions } from "./edits.ts";
import { helpActions } from "./help.ts";
import { modeActions } from "./modes.ts";
import { scrollActions } from "./scroll.ts";
import { sessionActions } from "./session.ts";

const GROUPS: Record<string, ActionDefinition>[] = [
	modeActions,
	editActions,
	scrollActions,
	sessionActions,
	helpActions,
	copyActions,
];

export const ACTIONS: Record<string, ActionDefinition> = {};
for (const group of GROUPS) {
	for (const [name, action] of Object.entries(group)) {
		if (ACTIONS[name]) throw new Error(`vim-mode: duplicate action "${name}"`);
		ACTIONS[name] = action;
	}
}
