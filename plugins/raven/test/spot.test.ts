import assert from "node:assert/strict";
import { it } from "node:test";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { spotOf, wordOf } from "../spot.ts";

const conversation = "12" as ConversationKey;

it("reads back the conversation and the change from the word they make", () => {
	for (const spot of [{ conversation }, { conversation, review: "e4d50a9d1d033d7c" }])
		assert.deepEqual(spotOf(wordOf(spot)), spot);
});

it("leaves out a change whose name doesn't fit, and reads no other word", () => {
	assert.equal(wordOf({ conversation, review: "a~b" }), "12");
	assert.equal(wordOf({ conversation, review: "x".repeat(300) }), "12");
	for (const word of ["", "main", "12~", "12~a~b", "12~a/b"]) assert.equal(spotOf(word), undefined, word);
});
