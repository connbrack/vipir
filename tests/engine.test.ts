/**
 * Engine tests. Buffers are written with "|" before the cursor character.
 * Run: node --test ~/.pi/agent/extensions/vim-mode/tests/
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { VimEngine } from "../core/engine.ts";
import { parseKeySequence } from "../core/keys.ts";
import { CommandParser } from "../core/parser.ts";
import { Registers } from "../core/registers.ts";

function setup(buffer: string) {
	let clipboard: string | undefined;
	const registers = new Registers({ write: (t) => (clipboard = t), read: () => clipboard });
	const engine = new VimEngine(registers);
	const lines = buffer.split("\n");
	const line = lines.findIndex((l) => l.includes("|"));
	const col = lines[line]!.indexOf("|");
	lines[line] = lines[line]!.replace("|", "");
	engine.load(lines, { line, col });
	return { engine, clipboard: () => clipboard };
}

function show(engine: VimEngine): string {
	const lines = [...engine.lines];
	const { line, col } = engine.cursor;
	lines[line] = lines[line]!.slice(0, col) + "|" + lines[line]!.slice(col);
	return lines.join("\n");
}

/** Feed keys like a user; returns the last engine result. */
function keys(engine: VimEngine, sequence: string) {
	const parser = new CommandParser();
	let last;
	let inserting = false;
	for (const token of parseKeySequence(sequence)) {
		if (inserting) {
			// Minimal insert mode: type characters, <Esc> leaves like the editor does.
			if (token === "<Esc>") {
				inserting = false;
				engine.endInsert();
				if (engine.cursor.col > 0) engine.cursor = { ...engine.cursor, col: engine.cursor.col - 1 };
				continue;
			}
			const { line, col } = engine.cursor;
			const text = engine.lines[line]!;
			engine.lines[line] = text.slice(0, col) + token + text.slice(col);
			engine.cursor = { line, col: col + 1 };
			continue;
		}
		const result = parser.feed(token, engine.mode !== "normal");
		if (result.status === "complete") last = engine.execute(result.command);
		if (result.status === "complete" && last?.mode === "insert") inserting = true;
	}
	return last;
}

function check(buffer: string, sequence: string, expected: string) {
	const { engine } = setup(buffer);
	keys(engine, sequence);
	assert.equal(show(engine), expected, `${JSON.stringify(buffer)} + ${sequence}`);
}

test("motions", () => {
	check("|foo bar.baz qux", "w", "foo |bar.baz qux");
	check("|foo bar.baz qux", "2w", "foo bar|.baz qux");
	check("|foo bar.baz qux", "2W", "foo bar.baz |qux");
	check("foo bar|.baz", "b", "foo |bar.baz");
	check("|foo bar", "e", "fo|o bar");
	check("foo |bar", "ge", "fo|o bar");
	check("|a b c d", "3l", "a b| c d");
	check("|abc", "$", "ab|c");
	check("   |abc", "0", "|   abc");
	check("  ab|c", "^", "  |abc");
	check("|one\ntwo\nthree", "G", "one\ntwo\n|three");
	check("one\ntwo\nth|ree", "gg", "|one\ntwo\nthree");
	check("one\ntwo\n|three", "2G", "one\n|two\nthree");
	check("|a,b,c", "2f,", "a,b|,c");
	check("|a,b,c", "t,", "|a,b,c");
	check("|a,b,c", "f,;", "a,b|,c");
	check("|(a [b] c)", "%", "(a [b] c|)");
	check("|a\nb\n\nc", "}", "a\nb\n|\nc");
	check("|foo\nbar\nfoo", "*", "foo\nbar\n|foo");
	check("|abcdef\nab", "$j", "abcdef\na|b");
});

test("word motion crosses lines and stops on empty lines", () => {
	check("|foo\n\nbar", "w", "foo\n|\nbar");
	check("fo|o\n  bar", "w", "foo\n  |bar");
});

test("operators with motions", () => {
	check("|foo bar baz", "dw", "|bar baz");
	check("|foo bar baz", "d2w", "|baz");
	check("|foo bar baz", "2dw", "|baz");
	check("foo |bar", "dw", "foo| ");
	check("|foo bar", "cwxx<Esc>", "x|x bar");
	check("fo|o bar", "cwz<Esc>", "fo|z bar");
	check("foo |bar baz", "d$", "foo| ");
	check("foo |bar baz", "D", "foo| ");
	check("a |b c", "dfc", "a| ");
	check("a |b c", "dtc", "a |c");
	check("|one\ntwo\nthree", "dj", "|three");
	check("one\n|two\nthree", "dk", "|three");
	check("|one\ntwo\nthree", "dG", "|");
	check("|foo bar", "gUiw", "|FOO bar");
	check("|Foo Bar", "g~~", "|fOO bAR");
	check("|foo", ">>", "  |foo");
	check("  |foo", "<<", "|foo");
});

test("dd, yy, p, P and counts", () => {
	check("one\n|two\nthree", "dd", "one\n|three");
	check("|one\ntwo\nthree", "2dd", "|three");
	check("one\ntwo\n|three", "dd", "one\n|two");
	check("|one\ntwo", "yyp", "one\n|one\ntwo");
	check("|one\ntwo", "yyP", "|one\none\ntwo");
	check("|one\ntwo", "ddp", "two\n|one");
	check("|abc", "xp", "b|ac");
	check("|abc", "yl3p", "aaa|abc");
	check("|abc", "3x", "|");
	check("ab|c", "X", "a|c");
});

test("text objects", () => {
	check("foo b|ar baz", "diw", "foo | baz");
	check("foo b|ar baz", "daw", "foo |baz");
	check('say "he|llo" now', 'di"', 'say "|" now');
	check('say "he|llo" now', 'da"', "say |now");
	check("f(a, |b)", "di(", "f(|)");
	check("f(a, |b)", "da(", "|f");
	check("f(a, (|b))", "2di(", "f(|)");
	check("x = {\n  |a,\n  b\n}", "di{", "x = {\n|}");
	check("f(|a)", "ci(z<Esc>", "f(|z)");
	check("p1\n|p1\n\np2", "dap", "|p2");
	check("p1\n|p1\n\np2", "dip", "|\np2");
});

test("simple changes", () => {
	check("|abc", "rx", "|xbc");
	check("|abc", "2rx", "x|xc");
	check("|abc", "~~", "AB|c");
	check("|a\n  b", "J", "a| b");
	check("|a\n  b", "gJ", "a|  b");
	check("x |9 y", "<C-a>", "x 1|0 y");
	check("x |9 y", "3<C-x>", "x |6 y");
});

test("undo and redo", () => {
	check("|one two", "dwu", "|one two");
	check("|one two", "dwu<C-r>", "|two");
	check("|a b c", "dwdwuu", "|a b c");
});

test("visual mode", () => {
	check("|foo bar", "vey", "|foo bar");
	check("|foo bar", "ved", "| bar");
	check("|one\ntwo\nthree", "Vjd", "|three");
	check("foo b|ar", "viwU", "foo |BAR");
	check("|ab cd", "vlo", "|ab cd");
	check("|abc", "v<Esc>", "|abc");
});

test("registers and clipboard", () => {
	const { engine, clipboard } = setup("|foo bar");
	keys(engine, "yiw");
	assert.equal(clipboard(), "foo");
	keys(engine, '"_dw');
	assert.equal(clipboard(), "foo");
	keys(engine, '"ayiw');
	assert.equal(clipboard(), "foo");
	keys(engine, '"ap');
	assert.equal(show(engine), "bba|rar");
});
