// What a session's agents read of a channel, in memory: the messages and who may send are the test's.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { EpochMs, PersonId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import type { TopMessage } from "../contract.ts";
import { Library, read } from "../reading.ts";

const [ANN, BEN] = ["ann", "ben"] as PersonId[] as [PersonId, PersonId];
const SESSION = ids.session("s1");
const message = (n: number, over: Partial<TopMessage> = {}): TopMessage => ({
	n,
	root: 0,
	author: { kind: "person", person: ANN, name: "Ann" },
	kind: "said",
	parts: [`Words ${n}`],
	audience: "everyone",
	at: 0 as EpochMs,
	answer: null,
	cut: false,
	notice: null,
	pressed: false,
	replies: 0,
	...over,
});

/** Reads `all`, oldest first, of which Ann alone may send to the session. */
const reads = (all: readonly TopMessage[], page: { root?: number; before?: number; limit?: number } = {}) =>
	Effect.runPromise(
		read({ root: 0, ...page }).pipe(
			Effect.provideService(
				Library,
				Library.of({
					older: (_root, before, limit) =>
						Effect.succeed(
							all
								.filter(({ n }) => n < before)
								.toReversed()
								.slice(0, limit),
						),
					threadOf: (n) => Effect.succeed(all.find((each) => each.n === n)?.root ?? null),
					maySend: (person) => Effect.succeed(person === ANN),
				}),
			),
		),
	);

it("gives the newest, oldest first, and older ones before a number", async () => {
	const all = Array.from({ length: 25 }, (_, at) => message(at + 1));
	const first = await reads(all);
	assert.deepEqual([first.messages.length, first.messages[0]?.message, first.older], [20, 6, true]);
	const rest = await reads(all, { before: 6 });
	assert.deepEqual([rest.messages.length, rest.messages[0]?.message, rest.older], [5, 1, false]);
});

it("says with each who said it, and whether they may send to the session that reads", async () => {
	const { messages } = await reads([
		message(1),
		message(2, { author: { kind: "person", person: BEN, name: "Ben" } }),
		message(3, { author: { kind: "agent", session: SESSION, handle: "builder" } }),
	]);
	assert.deepEqual(
		messages.map(({ from, by, maySend }) => [from, by, maySend]),
		[
			["Ann", "person", true],
			["Ben", "person", false],
			["builder", "agent", false],
		],
	);
});

it("says of an answer given as a link where it is, and has no words of it", async () => {
	const answer = { session: SESSION, conversation: "1" as ConversationKey, entry: 4 };
	const author = { kind: "agent", session: SESSION, handle: "builder" } as const;
	const { messages } = await reads([message(1, { author, kind: "answer", parts: [], answer })]);
	assert.deepEqual([messages[0]?.text, messages[0]?.answerIn], ["", SESSION]);
});

it("gives as much at a time as fits, each message whole, and a cut one only where it is too large alone", async () => {
	const long = "x".repeat(12_000);
	const all = [1, 2, 3].map((n) => message(n, { parts: [long] }));
	const page = await reads(all);
	assert.deepEqual([page.messages.map((each) => each.message), page.older], [[2, 3], true]);
	assert.ok(page.messages.every(({ text, cut }) => text === long && cut === undefined));
	const [huge] = (await reads([message(1, { parts: ["x".repeat(29_990)] })])).messages;
	assert.deepEqual([huge?.cut, huge!.text.length < 29_990], [true, true]);
});

it("marks a button's words, which its author didn't write", async () => {
	const { messages } = await reads([message(1), message(2, { pressed: true })]);
	assert.deepEqual(
		messages.map(({ pressed }) => pressed),
		[undefined, true],
	);
});

it("says of a reply's number whose thread it is in, and of none that there is no message", async () => {
	const all = [message(1), message(2, { root: 1 })];
	const why = (root: number) =>
		reads(all, { root }).then(
			() => "",
			(error: { cause: Error }) => error.cause.message,
		);
	assert.match(await why(2), /message 2 is no thread: it is a reply in the thread of message 1/);
	assert.match(await why(9), /no message 9 here/);
	assert.equal(await why(1), "");
});
