/**
 * Unit tests for the pure modules.
 * Run: node --test ~/.pi/agent/extensions/vim-mode/tests/
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { completeCommandLine } from "../commands/complete.ts";
import { buildCommandTable, parseCommandLine } from "../commands/registry.ts";
import { emptyConfig, mergeConfig, validateConfig } from "../config/schema.ts";
import { isPrintableToken, keyIdToVim, parseKeySequence } from "../core/keys.ts";
import { Keymap, SequenceResolver } from "../core/keymap.ts";

test("keyIdToVim converts pi key ids", () => {
	assert.equal(keyIdToVim("j"), "j");
	assert.equal(keyIdToVim("J"), "J");
	assert.equal(keyIdToVim("space"), "<Space>");
	assert.equal(keyIdToVim("escape"), "<Esc>");
	assert.equal(keyIdToVim("enter"), "<CR>");
	assert.equal(keyIdToVim("ctrl+u"), "<C-u>");
	assert.equal(keyIdToVim("shift+tab"), "<S-Tab>");
	assert.equal(keyIdToVim("<"), "<lt>");
});

test("parseKeySequence matches keyIdToVim spelling", () => {
	assert.deepEqual(parseKeySequence("<leader>y"), ["<leader>", "y"]);
	assert.deepEqual(parseKeySequence("<c-U>"), ["<C-u>"]);
	assert.deepEqual(parseKeySequence("<space>"), ["<Space>"]);
	assert.deepEqual(parseKeySequence("jj"), ["j", "j"]);
	assert.deepEqual(parseKeySequence("<"), ["<lt>"]);
	assert.deepEqual(parseKeySequence("a<b"), ["a", "<lt>", "b"]);
});

test("isPrintableToken", () => {
	assert.ok(isPrintableToken("j"));
	assert.ok(isPrintableToken("<Space>"));
	assert.ok(isPrintableToken("😀"));
	assert.ok(!isPrintableToken("<C-u>"));
	assert.ok(!isPrintableToken(""));
});

test("Keymap expands leader and tracks prefixes", () => {
	const keymap = new Keymap({ "<leader>s": "vim:abortAgent", g: null }, ["<Space>"]);
	assert.deepEqual(keymap.lookup(["<Space>"]), { exact: undefined, isPrefix: true });
	assert.deepEqual(keymap.lookup(["<Space>", "s"]), { exact: "vim:abortAgent", isPrefix: false });
	assert.deepEqual(keymap.lookup(["g"]), { exact: undefined, isPrefix: false });
	assert.deepEqual(keymap.continuations(["<Space>"]), [{ keys: "s", target: "vim:abortAgent" }]);
});

test("SequenceResolver: pending, run, replay, timeout", () => {
	const keymap = new Keymap({ g: "vim:a", gg: "vim:b", "<leader>x": "vim:c" }, ["<Space>"]);
	const resolver = new SequenceResolver(() => keymap);
	assert.deepEqual(resolver.feed("g"), { kind: "pending" });
	assert.deepEqual(resolver.feed("g"), { kind: "run", target: "vim:b", replay: [] });
	resolver.feed("g");
	assert.deepEqual(resolver.feed("z"), { kind: "run", target: "vim:a", replay: ["z"] });
	resolver.feed("g");
	assert.deepEqual(resolver.timeout(), { kind: "run", target: "vim:a" });
	resolver.feed("<Space>");
	assert.deepEqual(resolver.timeout(), { kind: "hint", prefix: ["<Space>"] });
	assert.deepEqual(resolver.feed("x"), { kind: "run", target: "vim:c", replay: [] });
	assert.deepEqual(resolver.feed("q"), { kind: "none", tokens: ["q"] });
});

test("mergeConfig: user wins, null removes", () => {
	const base = mergeConfig(emptyConfig(), { bindings: { normal: { x: "vim:deleteChar", u: "vim:undo" } } });
	const merged = mergeConfig(base, { leader: ",", bindings: { normal: { x: null, Q: "vim:quitForce" } } });
	assert.equal(merged.leader, ",");
	assert.deepEqual(merged.bindings.normal, { u: "vim:undo", Q: "vim:quitForce" });
	assert.equal(merged.escapeTimeoutMs, 250);
});

test("validateConfig drops bad fields and reports them", () => {
	const { config, errors } = validateConfig({ leader: 3, bindings: { normal: { a: 1 }, bogus: {} }, extra: 1 }, "test");
	assert.equal(config.leader, undefined);
	assert.deepEqual(config.bindings, { normal: {} });
	assert.equal(errors.length, 4);
});

test("parseCommandLine", () => {
	assert.deepEqual(parseCommandLine("q!"), { kind: "command", name: "q!", args: "" });
	assert.deepEqual(parseCommandLine("model  anthropic/x "), { kind: "command", name: "model", args: "anthropic/x" });
	assert.deepEqual(parseCommandLine("12"), { kind: "line", name: "12", args: "" });
	assert.deepEqual(parseCommandLine("!ls -la"), { kind: "shell", name: "!", args: "ls -la" });
	assert.deepEqual(parseCommandLine("  "), { kind: "empty", name: "", args: "" });
});

test("buildCommandTable: aliases, overrides, removal, additions", () => {
	const table = buildCommandTable({ w: "vim:noop", tree: null, todo: "submit:show todos" });
	assert.equal(table.get("qa!")?.target, "vim:quitForce");
	assert.equal(table.get("w")?.target, "vim:noop");
	assert.equal(table.get("tree"), undefined);
	assert.equal(table.get("todo")?.target, "submit:show todos");
});

test("completeCommandLine: names then arguments", () => {
	const sources = {
		commandNames: ["quit", "q", "q!", "model", "map"],
		completeArgs: (name: string, prefix: string) => (name === "model" ? ["a/one", "b/two"].filter((m) => m.startsWith(prefix)) : undefined),
	};
	assert.deepEqual(completeCommandLine("q", sources), ["q", "q!", "quit"]);
	assert.deepEqual(completeCommandLine("m", sources), ["map", "model"]);
	assert.deepEqual(completeCommandLine("model b", sources), ["model b/two"]);
	assert.deepEqual(completeCommandLine("map x", sources), []);
});
