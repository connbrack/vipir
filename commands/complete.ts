/**
 * nvim-style wildmenu completion for the ":" command line.
 *
 * completeCommandLine() is pure: given the text and the candidate sources it
 * returns full replacement strings. CommandLine cycles through them on <Tab>.
 */

export interface CompletionSources {
	/** All command names (vim-mode commands, aliases and pi slash commands). */
	commandNames: string[];
	/** Replacements for the full argument text, or undefined if the command has none. */
	completeArgs(commandName: string, argPrefix: string): string[] | undefined;
}

/** Return every full command-line string the text can complete to. */
export function completeCommandLine(text: string, sources: CompletionSources): string[] {
	const space = text.indexOf(" ");
	if (space === -1) {
		const names = [...new Set(sources.commandNames)].filter((name) => name.startsWith(text));
		return names.sort((a, b) => a.length - b.length || a.localeCompare(b));
	}
	const name = text.slice(0, space);
	const rest = text.slice(space + 1);
	// Completers receive the whole argument text and return whole replacements.
	const items = sources.completeArgs(name, rest) ?? [];
	return items.map((item) => `${name} ${item}`);
}
