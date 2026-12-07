/**
 * System clipboard backend.
 *
 * Tries, in order: wl-copy/wl-paste (Wayland), xclip, xsel (X11),
 * pbcopy/pbpaste (macOS). If none is installed, copying falls back to the
 * OSC 52 terminal escape (works over SSH in most terminals); reading then
 * only sees text vim-mode copied itself.
 */

import { execFileSync, spawnSync } from "node:child_process";
import type { Clipboard } from "../core/registers.ts";

interface Backend {
	name: string;
	copy: [string, string[]];
	paste: [string, string[]];
}

const BACKENDS: Backend[] = [
	{ name: "wl-clipboard", copy: ["wl-copy", []], paste: ["wl-paste", ["--no-newline"]] },
	{ name: "xclip", copy: ["xclip", ["-selection", "clipboard"]], paste: ["xclip", ["-selection", "clipboard", "-o"]] },
	{ name: "xsel", copy: ["xsel", ["--clipboard", "--input"]], paste: ["xsel", ["--clipboard", "--output"]] },
	{ name: "pbcopy", copy: ["pbcopy", []], paste: ["pbpaste", []] },
];

function commandExists(command: string): boolean {
	return spawnSync("sh", ["-c", `command -v ${command}`], { stdio: "ignore" }).status === 0;
}

function detectBackend(): Backend | undefined {
	const wayland = !!process.env.WAYLAND_DISPLAY;
	const x11 = !!process.env.DISPLAY;
	return BACKENDS.find((b) => {
		if (b.name === "wl-clipboard" && !wayland) return false;
		if ((b.name === "xclip" || b.name === "xsel") && !x11) return false;
		return commandExists(b.copy[0]);
	});
}

export function createSystemClipboard(): Clipboard & { backendName: string } {
	const backend = detectBackend();
	let fallbackText: string | undefined;

	return {
		backendName: backend?.name ?? "osc52",
		write(text: string): void {
			fallbackText = text;
			if (backend) {
				// wl-copy and xclip keep running to serve the selection, so don't wait for them.
				const [command, args] = backend.copy;
				const child = spawnSync(command, args, { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: 2000 });
				if (child.status === 0 || child.error === undefined) return;
			}
			process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
		},
		read(): string | undefined {
			if (!backend) return fallbackText;
			try {
				const [command, args] = backend.paste;
				return execFileSync(command, args, { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] });
			} catch {
				return fallbackText;
			}
		},
	};
}
