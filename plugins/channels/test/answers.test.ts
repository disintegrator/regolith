// Whose answer it is, over entries as Pi Roam writes them.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { conclude } from "../answers.ts";
import { answer, helper, message, news, other, typed } from "./entries.ts";

/** What is posted when the run settles, and when it fails: the answer's words, and `line`. */
const posted = (...entries: readonly EntryRecord[]) => {
	const { answer: settled, beforeLine, line } = conclude(entries);
	return {
		settled: settled?.text ?? null,
		failed: [...(beforeLine === null ? [] : [beforeLine.text]), ...(line ? ["line"] : [])],
	};
};
const settled = (...entries: readonly EntryRecord[]) => posted(...entries).settled;

describe("the thread gets", () => {
	it("the answer to its message, and of several the newest", () => {
		assert.equal(settled(message(1), answer(2, "Done.")), "Done.");
		assert.equal(settled(message(1), answer(2, "I asked a helper."), helper(3), answer(4, "All done.")), "All done.");
	});

	it("nothing of what a person asked in the session itself, also with another plugin's widget", () => {
		assert.equal(settled(typed(1), answer(2, "To Ann.")), null);
		assert.equal(settled(typed(1, "a.widget"), answer(2, "To Ann.")), null);
	});

	it("an answer to both", () => {
		assert.equal(settled(message(1), typed(2), answer(3, "For both.")), "For both.");
	});

	it("what comes of another agent's message, a helper's report or a plugin's news", () => {
		for (const each of [other, helper, news]) assert.equal(settled(each(1), answer(2, "So.")), "So.");
	});

	it("a helper's result although someone wrote in the session meanwhile", () => {
		const asked = [message(1), answer(2, "I asked a helper."), typed(3), answer(4, "To Ann.")];
		assert.equal(settled(...asked, helper(5), answer(6, "All done.")), "All done.");
	});

	it("its own answer when someone writes in the session right after it", () => {
		assert.equal(settled(message(1), answer(2, "Done."), typed(3), answer(4, "To Ann.")), "Done.");
		assert.equal(settled(message(1), answer(2, "Done."), typed(3)), "Done.");
	});

	it("nothing of a stretch only a person in the session asked in, whatever is asked after its last answer", () => {
		const own = [typed(1), answer(2, "To Ann."), helper(3), answer(4, "More for Ann.")];
		assert.equal(settled(...own), null);
		assert.equal(settled(...own, message(5)), null);
	});
});

it("an answer is what ends a run, cut off by the model's limit too, and a step is none", () => {
	assert.equal(settled(message(1), answer(2, "Cut", "length")), "Cut");
	assert.equal(settled(message(1), answer(2, "Said.", "toolUse")), "Said.");
	assert.equal(settled(message(1), answer(2, "I look.", "toolUse", 1)), null);
	assert.equal(settled(message(1), answer(2, "Bro", "aborted")), null);
	assert.equal(settled(message(1), answer(2, " ")), null);
});

it("a failure gets a line when the thread would have got the answer", () => {
	assert.deepEqual(posted(message(1)).failed, ["line"]);
	assert.deepEqual(posted(typed(1)).failed, []);
	assert.deepEqual(posted(message(1), answer(2, "I asked a helper."), helper(3)).failed, ["line"]);
	assert.deepEqual(posted(message(1), answer(2, "Bro", "error"), typed(3), answer(4, "", "error")).failed, ["line"]);
});

it("an answer that was asked for goes before the line of what failed after it", () => {
	assert.deepEqual(posted(message(1), answer(2, "Done."), message(3)).failed, ["Done.", "line"]);
	assert.deepEqual(posted(message(1), answer(2, "Done."), typed(3)).failed, ["Done."]);
});

it("a failure is known by the newest input or step, and the mark by the newest answer", () => {
	const { newest, answeredUpTo } = conclude([message(1), answer(2, "Done."), message(3), answer(4, "", "error")]);
	assert.deepEqual([newest, answeredUpTo], [4, 2]);
});
