// What an agent may write: how much for whom, what it may offer and declare, and how often it may post. Pure.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MarkdownBlocks, parseBlock } from "@earendil-works/elanor-markdown/core";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { allowance, POSTS_MAX, POSTS_MS } from "../allowance.ts";
import { type ChannelId, HandleKind } from "../contract.ts";
import { resolved, undeclarable } from "../offering.ts";
import { openingOf, overLimit, unreadable } from "../wording.ts";

const json = JSON.stringify;
const words = (count: number) => Array.from({ length: count }, () => "word").join(" ");

describe("a post", () => {
	it("for everyone has at most 128 words and 1,000 characters, and a refusal says how many it had", () => {
		assert.equal(overLimit(words(128), "everyone"), undefined);
		assert.match(overLimit(words(129), "everyone")!, /at most 128 words and 1000 characters; this one has 129 words/);
		assert.equal(overLimit("字".repeat(1000), "everyone"), undefined);
		assert.match(overLimit("字".repeat(1001), "everyone")!, /1 words and 1001 characters/);
	});

	it("for details has a short first paragraph, a heading before it counted, and a rest of any length", () => {
		assert.equal(overLimit(`${words(50)}\n\n${words(500)}`, "details"), undefined);
		assert.match(overLimit(`# Two words\n\n${words(48)}`, "details")!, /this one has 51 words/);
		assert.notEqual(overLimit(words(51), "details"), undefined);
		assert.notEqual(overLimit(`${"字".repeat(401)}\n\nx`, "details"), undefined);
	});

	it("for agents has no such limit", () => assert.equal(overLimit(words(999), "agents"), undefined));

	it("opens with its first paragraph, whatever stands before it, else with its first block, as the page folds it", () => {
		const folded = {
			"- a\n- b\n\n- c\n\nHello\nyou\n\nRest": "- a\n- b\n\n- c\n\nHello\nyou",
			"# Title\nHello\n\nRest": "# Title\nHello",
			"```\na\n\nb\n```\n\n- c": "```\na\n\nb\n```",
			"> quoted\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nHello\n\nRest":
				"> quoted\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nHello",
			"---\n\nHello\n```\ncode\n```": "---\n\nHello",
			"Only this": "Only this",
		};
		for (const [text, wanted] of Object.entries(folded)) {
			assert.equal(openingOf(text).trim(), wanted);
			// What the page itself makes of it.
			const { settled, open } = new MarkdownBlocks().update(text);
			const blocks = [...settled, ...open];
			const paragraph = blocks.findIndex((block) => parseBlock(block).nodes.some(isParagraph));
			const next = blocks[Math.max(paragraph, 0) + 1];
			assert.equal(text.slice(0, next?.start).trim(), wanted, "the page's");
		}
	});
});

const isParagraph = ({ type }: { readonly type: string }) => type === "paragraph";

describe("a button and a declaration", () => {
	const REVIEWER = { handle: ids.thing("h2", HandleKind), name: "reviewer" };
	const FAR = { handle: ids.thing("h1", HandleKind), name: "reviewer" };

	it("names a handle there is, the nearest one first, or is told which there are", () => {
		const offered = resolved([{ label: "Go", text: "Go on.", handle: "@reviewer" }], [REVIEWER, FAR]);
		assert.deepEqual(offered, [{ label: "Go", text: "Go on.", handle: REVIEWER.handle, handleName: "reviewer" }]);
		const wrong = resolved([{ label: "Go", text: "Go on.", handle: "rewiever" }], [REVIEWER]);
		assert.match(json(wrong), /no handle .*rewiever.* here\. There are: reviewer\./);
	});

	it("is at most four, of 40 and 2,000 characters", () => {
		const button = { label: "x".repeat(40), text: "x".repeat(2000) };
		assert.equal(resolved([button, button, button, button], []).length, 4);
		assert.match(json(resolved([button, button, button, button, button], [])), /At most 4 buttons/);
		assert.match(json(resolved([{ ...button, label: "x".repeat(41) }], [])), /A label has at most 40/);
		assert.match(json(resolved([{ ...button, text: "x".repeat(2001) }], [])), /at most 2000/);
	});

	it("has no character that nobody sees, and pushes no words out of sight", () => {
		for (const unseen of ["\u202E", "\u200B", "\u{E0041}", "\u0007", "\t"])
			assert.match(unreadable("It", `go${unseen}on`, 100, true)!, /nobody sees/, JSON.stringify(unseen));
		for (const seen of ["👩‍💻", "می‌خواهم", "a\n\nb"]) assert.equal(unreadable("It", seen, 100, true), undefined);
		assert.match(unreadable("It", "a\n\n\nb", 100, true)!, /one empty line/);
		assert.match(unreadable("It", "a\n \n\t\nb", 100, true)!, /one empty line/);
		assert.match(unreadable("It", "a\nb", 100, false)!, /one line/);
		assert.match(unreadable("It", " ", 100, false)!, /empty/);
	});

	it("hides no words by what is drawn as nothing, whatever it is called", () => {
		const hidden = {
			"a variation selector": "go\uFE01on",
			"one of the supplement": "go\u{E0101}on",
			"an emoji's selector behind a letter": "go\uFE0Fon",
			"a Hangul filler": "go\u3164on",
			"a grapheme joiner": "go\u034Fon",
			"a braille blank": "go\u2800on",
			"a line separator": "go\u2028on",
			"a paragraph separator": "go\u2029on",
			"joiners in a row": `می${"\u200D".repeat(400)}خ`,
			"joiners by turns": `می${"\u200D\u200C".repeat(200)}خ`,
			"a joiner in plain letters": "go\u200Don",
			"marks piled over the lines around": `o${"\u0301".repeat(5)}`,
		};
		for (const lines of [true, false])
			for (const [what, text] of Object.entries(hidden))
				assert.match(unreadable("It", text, 2000, lines) ?? "", /nobody sees/, what);
	});

	it("pushes no words out of sight by wide or no-break spaces, and may have ordinary ones and indent a line", () => {
		for (const space of ["\u00A0", "\u2003", "\u3000", "\u00A0 "])
			assert.match(
				unreadable("It", `Go.${space.repeat(4)}Not.`, 2000, true) ?? "",
				/3 wide or no-break/,
				json(space),
			);
		for (const fine of [
			"Do:\n- one\n    - two",
			`if (a) {\n${" ".repeat(12)}b();\n}`,
			"10\u00A0000 m",
			"One.     Two.",
		])
			assert.equal(unreadable("It", fine, 2000, true), undefined, fine);
	});

	it("may have emoji and scripts that need what is not drawn", () => {
		for (const fine of [
			"❤️‍🔥",
			"🏳️‍🌈 go",
			"👩🏽‍💻",
			"1️⃣ first",
			"☺️",
			"می‌خواهم",
			"क्‍ष",
			"Tiếng Việt".normalize("NFD"),
			"שָׁלוֹם",
		])
			assert.equal(unreadable("It", fine, 100, false), undefined, fine);
	});

	it("declares one line of 200 characters each, or nothing", () => {
		assert.equal(undeclarable({ running: "", waitingFor: "x".repeat(200) }), undefined);
		assert.match(undeclarable({ running: "", waitingFor: "x".repeat(201) })!, /What you wait for has at most 200/);
		assert.match(undeclarable({ running: "a\nb", waitingFor: "" })!, /What still runs is one line/);
	});
});

it("a session posts ten times in ten minutes in a channel, and may again as the first grows old", () => {
	const [one, two] = [ids.session("s1"), ids.session("s2")];
	const channel = "c" as ChannelId;
	const posts = allowance();
	for (let at = 0; at < POSTS_MAX; at++) assert.equal(posts.take(one, channel, at), undefined);
	assert.equal(posts.take(one, channel, 50), POSTS_MS);
	assert.equal(posts.take(two, channel, 50), undefined, "each session its own");
	assert.equal(posts.take(one, "d" as ChannelId, 50), undefined, "in each channel");
	assert.equal(posts.take(one, channel, POSTS_MS), undefined);
	posts.giveBack(one, channel);
	assert.equal(posts.take(one, channel, POSTS_MS), undefined, "one that was refused isn't counted");
});
