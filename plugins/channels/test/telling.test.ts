// What an answer looks like in its thread: by the channel's setting, and cut to what a message may hold.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type Form, formOf } from "../settings.ts";
import { bytesOf, cutTo, told } from "../telling.ts";

const ANSWER = { conversation: "c1" as ConversationKey, entry: 7, text: "Fixed.\n\nIt was the filter." };
const as = (form: Form, text = ANSWER.text) =>
	told({ ...ANSWER, text }, { session: ids.session("s"), handle: "builder", form });

it("whole, folded, or a link that has no word of it", () => {
	const whole = as("whole");
	assert.deepEqual([whole.kind, whole.audience, whole.parts], ["answer", "everyone", [ANSWER.text]]);
	assert.deepEqual([as("folded").audience, as("folded").parts], ["details", [ANSWER.text]]);
	const link = as("link", "x".repeat(40_000));
	assert.deepEqual([link.kind, link.audience, link.parts], ["answer", "everyone", []]);
	assert.deepEqual(link.answer, { session: "s", conversation: "c1", entry: 7 });
	assert.deepEqual(link.author, { kind: "agent", session: "s", handle: "builder" });
});

it("a channel without a setting folds it in a project, and links to it in Global", () => {
	assert.equal(formOf({ answers: "", cap: 5 }, false), "folded");
	assert.equal(formOf({ answers: "", cap: 5 }, true), "link");
	assert.equal(formOf({ answers: "whole", cap: 5 }, true), "whole");
});

it("a long one is cut at a paragraph, else a line, else a word", () => {
	const long = (between: string) => Array.from({ length: 20 }, (_, n) => `${n}`.repeat(9)).join(between);
	for (const between of ["\n\n", "\n", " "]) {
		const { text, cut } = cutTo(long(between), 100);
		assert.ok(cut && bytesOf([text]) <= 100 && text.length > 50);
		assert.ok(long(between).startsWith(`${text}${between}`), `cut at ${JSON.stringify(between)}`);
	}
	assert.equal(as("folded", "x".repeat(40_000)).kind, "cut-answer");
	assert.ok(bytesOf(as("whole", '"\n'.repeat(20_000)).parts) <= 30_000, "as it is sent, not as it is read");
});

it("one without a place to cut is never cut inside a character", () => {
	for (let max = 20; max < 28; max++) {
		const { text } = cutTo("😀".repeat(20), max);
		assert.equal(text.replaceAll("😀", ""), "");
	}
	assert.deepEqual(cutTo("Fits.", 100), { text: "Fits.", cut: false });
});
