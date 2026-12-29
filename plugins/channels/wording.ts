// What an agent may write in a channel: how much for whom, and which characters where people read a line of its own.
import type { Audience } from "./contract.ts";

/** The most words an agent writes to people, in a whole message or in the paragraph that shows before the rest. */
const WORDS = { everyone: 128, details: 50 } as const;
/** The same in characters: a word may be long, and not every script puts spaces between its words. */
const CHARACTERS = { everyone: 1000, details: 400 } as const;

/** Why an agent may not post `text` for `audience`, for it to write anew; undefined: it may. */
export function overLimit(text: string, audience: Audience): string | undefined {
	if (audience === "agents") return undefined;
	const counted = audience === "details" ? openingOf(text) : text;
	const words = counted.split(/\s+/).filter((word) => word !== "").length;
	const characters = Array.from(counted).length;
	if (words <= WORDS[audience] && characters <= CHARACTERS[audience]) return undefined;
	const [what, advice] =
		audience === "details"
			? ["The first paragraph of a message for details", "Shorten it: the rest may be long, and is folded"]
			: ["A message for everyone", 'Shorten it, or post it for "details" with a short first paragraph'];
	return (
		`${what} has at most ${WORDS[audience]} words and ${CHARACTERS[audience]} characters; this one has ` +
		`${words} words and ${characters} characters. ${advice}.`
	);
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(\s|$)/;
const LIST = /^ {0,3}([-*+]|\d{1,9}[.)])\s/;
/** What begins neither a paragraph nor goes on with one: a quote, a rule, HTML. */
const OTHER = /^ {0,3}(>|<[a-z/!]|([-*_])(\s*\2){2,}\s*$)/i;

/**
 * What shows of Markdown `text` while it is folded: its blocks up to the first paragraph, else its first block. By lines,
 * for a server can't load the page's own reader of Markdown: a block it takes for another kind is counted, or isn't,
 * and shows as it is all the same.
 */
export function openingOf(text: string): string {
	const lines = text.split("\n");
	let first: number | undefined;
	for (let at = 0; at < lines.length;) {
		const line = lines[at]!;
		if (line.trim() === "") {
			at++;
			continue;
		}
		const { end, paragraph } = blockAt(lines, at);
		first ??= end;
		if (paragraph) return lines.slice(0, end).join("\n");
		at = end;
	}
	return lines.slice(0, first).join("\n");
}

/** Where the block that begins at line `at` ends, and whether it is a paragraph. */
function blockAt(lines: readonly string[], at: number): { readonly end: number; readonly paragraph: boolean } {
	const line = lines[at]!;
	const until = (ends: (next: string, at: number) => boolean): number => {
		const found = lines.findIndex((next, n) => n > at && ends(next, n));
		return found === -1 ? lines.length : found;
	};
	const isBlank = (next: string | undefined) => next === undefined || next.trim() === "";
	const fence = FENCE.exec(line)?.[1];
	if (fence !== undefined) {
		const close = until((next) => next.trim().startsWith(fence) && next.trim().replaceAll(fence[0]!, "") === "");
		return { end: Math.min(close + 1, lines.length), paragraph: false };
	}
	if (HEADING.test(line)) return { end: at + 1, paragraph: false };
	if (LIST.test(line))
		// A gap ends it only before something that is neither indented nor another point of it.
		return {
			end: until((next, n) => isBlank(lines[n - 1]) && !isBlank(next) && !/^\s{2,}/.test(next) && !LIST.test(next)),
			paragraph: false,
		};
	if (OTHER.test(line)) return { end: until(isBlank), paragraph: false };
	const table = line.includes("|") && /^[\s|:-]*-[\s|:-]*$/.test(lines[at + 1] ?? "");
	const code = /^( {4}|\t)/.test(line);
	if (table || code) return { end: until(isBlank), paragraph: false };
	const end = until(
		(next) => isBlank(next) || FENCE.test(next) || HEADING.test(next) || LIST.test(next) || OTHER.test(next),
	);
	return { end, paragraph: true };
}

/**
 * What a button or a declaration can't have, for a person reads it before they send it, and an agent after: characters
 * that turn the words around, are drawn as nothing or as an empty space, or pile up over the lines around them. Joiners
 * and the selector of emoji are needed by some scripts and by emoji, so they may stand where these have them.
 */
const UNSEEN = [
	/(?!\n|\u200C|\u200D|\uFE0F)[\p{C}\p{Default_Ignorable_Code_Point}]/u,
	// Line and paragraph separators, and a braille cell without a dot.
	/[\p{Zl}\p{Zp}\u2800]/u,
	// Two in a row, but for the selector and the joiner inside an emoji such as a heart on fire.
	/(?!\uFE0F\u200D(?!\u200C|\u200D|\uFE0F))(?:\u200C|\u200D|\uFE0F){2}/u,
	/(?<!\p{Emoji})\uFE0F/u,
	/(?<=\p{ASCII})(?:\u200C|\u200D)/u,
	/\p{Mn}{5}/u,
];

/**
 * Wide and no-break spaces, more than three before a letter: they fill lines, and push words out of sight. Ordinary
 * ones don't, however many: the page lets them hang over a line's end.
 */
const WIDE = /(?:[^\S\n ] *){4}/;

/** Why `text`, called `what`, can't stand where people read it; undefined: it can. `lines`: it may have several. */
export function unreadable(what: string, text: string, max: number, lines: boolean): string | undefined {
	if (text.trim() === "") return `${what} is empty.`;
	const length = Array.from(text).length;
	if (length > max) return `${what} has at most ${max} characters; this one has ${length}.`;
	if (!lines && text.includes("\n")) return `${what} is one line.`;
	if (/\n\s*\n\s*\n/.test(text)) return `${what} has at most one empty line in a row.`;
	if (UNSEEN.some((unseen) => unseen.test(text)))
		return `${what} has characters that nobody sees. Write it without them.`;
	if (WIDE.test(text)) return `${what} has at most 3 wide or no-break spaces in a row. Write ordinary ones.`;
	return undefined;
}
