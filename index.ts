/**
 * vim-mode: Vim key bindings for pi's prompt editor.
 *
 * Entry point: loads config, installs VimEditor in TUI sessions, shows the
 * mode in the footer and registers /vim to toggle the extension.
 * See REQUIREMENTS.md for behaviour and the folder layout.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { buildCommandTable } from "./commands/registry.ts";
import { createSystemClipboard } from "./actions/clipboard.ts";
import { ConfigStore, USER_CONFIG_PATH } from "./config/load.ts";
import { BINDING_MODES } from "./config/schema.ts";
import { VimEditor } from "./editor.ts";
import { Registers } from "./core/registers.ts";
import { parseTarget } from "./targets/dispatch.ts";
import { modeLabel, resetCursorShape } from "./ui/mode-indicator.ts";

const STATUS_ID = "vim-mode";

/** Every target in the config must resolve; report the ones that do not. */
function findTargetErrors(config: ConfigStore): string[] {
	const errors: string[] = [];
	const check = (where: string, target: string | null | undefined) => {
		if (!target) return;
		const parsed = parseTarget(target);
		if ("error" in parsed) errors.push(`${where}: ${parsed.error}`);
	};
	for (const mode of BINDING_MODES) {
		for (const [lhs, target] of Object.entries(config.current.bindings[mode])) check(`bindings.${mode}.${lhs}`, target);
	}
	for (const [name, { target }] of buildCommandTable(config.current.commands)) check(`commands.${name}`, target);
	return errors;
}

export default function vimMode(pi: ExtensionAPI) {
	const config = new ConfigStore();
	// Shared by every editor instance, so yanks survive /new and session switches.
	const registers = new Registers(createSystemClipboard());
	let ctx: ExtensionContext | undefined;
	let enabled = true;
	let cursorNoticeShown = false;

	const reportConfigProblems = (context: ExtensionContext) => {
		const problems = [...config.errors, ...findTargetErrors(config)];
		if (problems.length > 0) {
			context.ui.notify(`vim-mode config (${USER_CONFIG_PATH}):\n${problems.join("\n")}`, "warning");
		}
	};

	const install = (context: ExtensionContext) => {
		const hardwareCursor = (pi.getSettings() as { showHardwareCursor?: boolean }).showHardwareCursor === true;
		if (!hardwareCursor && !cursorNoticeShown) {
			cursorNoticeShown = true;
			context.ui.notify('vim-mode: set "showHardwareCursor": true in settings.json for bar/block cursor shapes', "info");
		}
		context.ui.setEditorComponent(
			(tui, theme, keybindings) =>
				new VimEditor(tui, theme, keybindings, {
					pi,
					config,
					registers,
					getCtx: () => ctx,
					hardwareCursor,
					onModeChange: (mode) => ctx?.ui.setStatus(STATUS_ID, modeLabel(mode)),
				}),
		);
	};

	const uninstall = (context: ExtensionContext) => {
		context.ui.setEditorComponent(undefined);
		context.ui.setStatus(STATUS_ID, undefined);
		resetCursorShape();
	};

	pi.on("session_start", (_event, context) => {
		ctx = context;
		if (context.mode !== "tui") return;
		reportConfigProblems(context);
		if (enabled) install(context);
	});

	pi.on("session_shutdown", () => {
		if (ctx?.mode === "tui") resetCursorShape();
	});

	config.onChange(() => {
		if (ctx?.mode === "tui") reportConfigProblems(ctx);
	});

	pi.registerCommand("vim", {
		description: "Toggle vim-mode",
		handler: async (_args, context) => {
			if (context.mode !== "tui") return;
			enabled = !enabled;
			if (enabled) install(context);
			else uninstall(context);
			context.ui.notify(`vim-mode ${enabled ? "on" : "off"}`, "info");
		},
	});
}
