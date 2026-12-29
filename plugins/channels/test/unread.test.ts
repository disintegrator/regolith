// What counts as unread, and what reading one thread reads of its channel.
import assert from "node:assert/strict";
import { it } from "node:test";
import { ReadUpTo } from "../contract.ts";
import { isUnread, readByThread, readingOf } from "../unread.ts";

it("takes a channel without a mark as not read at all, and one without a summary as empty", () => {
	assert.equal(isUnread(readingOf({ summary: { newest: 3, needsYou: 0 }, marks: {} })), true);
	assert.equal(isUnread(readingOf({ summary: null, marks: {} })), false);
	assert.equal(isUnread(readingOf({ summary: { newest: 3, needsYou: 0 }, marks: { [ReadUpTo.name]: 3 } })), false);
});

it("reads a channel to its end by a thread that has all that is new in it", () => {
	assert.equal(readByThread({ newest: 9, readUpTo: 7 }, [2, 5, 8, 9]), 9);
});

it("leaves a channel unread when something new is outside the thread", () => {
	assert.equal(readByThread({ newest: 9, readUpTo: 6 }, [2, 5, 8, 9]), 0);
	assert.equal(readByThread({ newest: 10, readUpTo: 7 }, [2, 8, 9]), 0);
});
