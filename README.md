# vipir

**vi + pi, remapped** (pronounced "viper").

Vim modal editing for the [pi](https://github.com/earendil-works/pi) prompt editor. Pure TypeScript inside pi: no nvim process and no external dependencies.

```
-- NORMAL --   ciw  dap  yi(  :model  <Space>y  <C-d>
```

## Features

- **Modes:** insert, normal, visual, visual-line, command-line (`:`) and copy. The mode shows in the footer, and the cursor changes shape to match: a bar in insert mode, a block in normal mode.
- **Real Vim grammar:** `["x][count]operator[count]motion` with `d c y > < g~ gu gU`, counts, `.` repeat, undo/redo, and a search with `/ ? n N * #`.
- **Motions:** `w W b B e E ge 0 ^ $ g_ gg G f F t T ; , % { }`.
- **Text objects:** `iw aw iW aW i" a" i' a' i( a( i[ a[ i{ a{ i< a< ip ap is as`.
- **Registers:** the system clipboard is the unnamed register (like `unnamedplus`), plus `"a`–`"z` and the black hole `"_`. The clipboard backend is detected automatically: `wl-copy`, `xclip`, `xsel`, `pbcopy`, with OSC 52 as the fallback.
- **`:` command line:** history and wildmenu-style `<Tab>` completion of command names, model names, `:set` options and `:map` modes.
- **Copy mode:** move through the rendered transcript with Vim keys and yank to the clipboard (`<Space>y` or `:copy`).
- **Transcript scrolling:** `<C-u> <C-d> <C-e> <C-y> <C-b> <C-f>` in normal mode.
- **Leader bindings** with a which-key popup that lists the next keys when you pause.
- **Configurable in JSON:** bind keys to Vim actions, pi slash commands, pi keybindings, literal prompts or sequences of these.

## Install

Clone into pi's extensions folder:

```sh
git clone <repo-url> ~/.pi/agent/extensions/vipir
```

Recommended setting in `~/.pi/agent/settings.json`, needed for the bar/block cursor shapes:

```json
{ "showHardwareCursor": true }
```

Transcript scrolling and copy mode need `"tuiMode": "fullscreen"` (pi's default).

Use `/vim` to turn the extension on or off for the current session.

## Quick reference

| Key | Mode | Action |
|---|---|---|
| `Esc` / `jj` | insert | Normal mode (`Esc` never aborts the agent) |
| `Enter` | insert | Newline |
| `Enter` | normal | Submit (a steer message while the agent runs) |
| `<C-p>` / `<C-n>` | insert, normal | Previous / next prompt |
| `<Space>s` | normal | Stop the agent |
| `<Space>y` | normal | Copy mode |
| `<Space>m` `n` `t` `r` `c` | normal | `/model` `/new` `/tree` `/resume` `/compact` |
| `<Space>?` | normal | Show bindings |
| `<C-u>` / `<C-d>` | normal | Scroll the transcript half a page |

`Ctrl-c` does nothing. Keys that vipir does not bind pass through to pi.

### `:` commands

| Command | Action |
|---|---|
| `:w` | Submit |
| `:q` | Quit if the prompt is empty (`E37` otherwise) |
| `:q!` / `:qa!` | Quit |
| `:wq` / `:x` | Submit, then quit |
| `:e!` | Clear the prompt |
| `:new` `:model [name]` `:compact` `:tree` `:resume` | Matching pi command |
| `:abort` / `:stop` | Stop the agent |
| `:copy` | Copy mode |
| `:yank last` | Yank the last assistant message (raw markdown) |
| `:set leader=<key>` `:set jj` `:set nojj` | Session options |
| `:map <mode> <lhs> <target>` | Session binding |
| `:reload` | Reload the config |
| `:help` / `:maps` | Show bindings and commands |
| `:!<cmd>` | Run a shell command |
| `:<n>` | Go to line n |
| `:foo` | Anything unknown runs `/foo` |

## Configuration

Defaults are in `config/default.json`. Put your overrides in `~/.pi/agent/vim-mode.json`. They are deep-merged over the defaults, and `null` removes a binding. Config errors show a warning and never crash pi.

```json
{
  "leader": "<Space>",
  "escapeSequence": "jk",
  "escapeTimeoutMs": 250,
  "timeoutMs": 1000,
  "bindings": {
    "normal": {
      "<leader>t": "submit:run the tests",
      "<leader>a": "insert:@",
      "<leader>N": "seq:[\"vim:clear\",\"pi:/new\"]",
      "<leader>c": null
    }
  },
  "commands": {
    "wq": "seq:[\"vim:submit\"]"
  }
}
```

### Targets

| Prefix | Meaning | Example |
|---|---|---|
| `vim:<action>` | Built-in Vim action | `vim:deleteLine` |
| `pi:<command>` | pi slash command (built-in or extension) | `pi:/compact` |
| `pi-key:<id>` | pi keybinding action | `pi-key:app.tools.expand` |
| `submit:<text>` | Send text as a prompt | `submit:run the tests` |
| `insert:<text>` | Insert text into the prompt | `insert:@` |
| `seq:[...]` | Run targets in order | `seq:["vim:clear","pi:/new"]` |

## Development

```sh
node --test tests/
```

See [REQUIREMENTS.md](REQUIREMENTS.md) for the full behaviour spec, the code layout and the pi API notes.

## Not yet supported

Macros (`q`/`@`), marks, ex ranges and `:s`.

## How it was built

vipir was coded agentically in pi itself: written, tested and refined by an AI coding agent running inside pi.

## License

TBD
