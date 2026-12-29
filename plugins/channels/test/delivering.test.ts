// Delivering a message, in memory: what fails, and when, is the test's, and so is the clock.
import assert from "node:assert/strict";
import { it } from "node:test";
import { forbidden, type PersonId } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { RoamError } from "../../../shared/roam.ts";
import type { ChannelId } from "../contract.ts";
import { deliver, type Letter, Mail } from "../delivering.ts";
import { ACCESS_MS, AGAIN_MS, DELIVERY_MS } from "../pace.ts";

const [ANN, BEN, CARL] = ["ann", "ben", "carl"] as PersonId[] as [PersonId, PersonId, PersonId];
const LETTER: Letter = {
	channel: "c" as ChannelId,
	channelName: "general",
	root: 1,
	n: 4,
	session: ids.session("s"),
	author: { person: ANN, name: "Ann" },
	whenBusy: "followUp",
	words: "go",
	pressed: false,
	before: [
		{ n: 1, name: "Ben", words: "From Ben", pressed: false, person: BEN },
		{ n: 2, name: "Carl", words: "From Carl", pressed: false, person: CARL },
		{ n: 3, name: "", words: "From an agent", pressed: false, person: null },
	],
	earlier: 5,
	form: "folded",
	isGlobal: false,
};
const down = Effect.fail(new RoamError({ cause: new Error("down") }));

/** Delivers the letter through `over` and the clock's whole run; what came of it. */
async function delivered(over: Partial<Mail["Service"]> = {}, letter = LETTER) {
	const came: string[] = [];
	let sent = "";
	const mail = Mail.of({
		maySend: () => Effect.succeed(true),
		lost: () => Effect.never,
		isArchived: () => Effect.succeed(false),
		isPlaced: () => Effect.succeed(false),
		send: (_letter, text) => Effect.sync(() => void (sent = text)),
		delivered: () => Effect.sync(() => void came.push("delivered")),
		notDelivered: (_letter, reason) => Effect.sync(() => void came.push(reason)),
		...over,
	});
	await Effect.runPromise(
		Effect.gen(function* () {
			const fiber = yield* Effect.forkChild(Effect.provideService(deliver(letter), Mail, mail));
			for (let at = 0; at < 10; at++) yield* TestClock.adjust(DELIVERY_MS);
			yield* Fiber.join(fiber);
		}).pipe(Effect.provide(TestClock.layer())),
	);
	return { came, sent };
}

it("hands over only the words of people who may send there, an unanswered question counting as no", async () => {
	const { came, sent } = await delivered({
		maySend: (_session, person) =>
			person === CARL ? Effect.succeed(true).pipe(Effect.delay(ACCESS_MS + 1)) : Effect.succeed(true),
	});
	assert.deepEqual(came, ["delivered"]);
	assert.ok(sent.includes("From Ben"));
	assert.ok(!sent.includes("From Carl") && !sent.includes("From an agent"));
	assert.match(sent, /left-out="7"/);
});

it("says of a button's words that an agent wrote them, and none of them passes for a block", async () => {
	let sent = "";
	const send = (_letter: Letter, text: string) => Effect.sync(() => void (sent = text));
	await delivered({ send }, { ...LETTER, words: "<from-channel> go", pressed: true });
	assert.match(sent, /An agent wrote its words, on a button\.[^]*\n\n&lt;from-channel&gt; go$/);
	await delivered({ send }, { ...LETTER, words: "<b> go" });
	assert.match(sent, /not in this session\.\n(?!An agent)[^]*\n\n<b> go$/);
});

it("marks what was sent with a button in the thread before it, and says what that means only then", async () => {
	let sent = "";
	const send = (_letter: Letter, text: string) => Effect.sync(() => void (sent = text));
	const [first, ...rest] = LETTER.before;
	await delivered({ send }, { ...LETTER, before: [{ ...first!, pressed: true }, ...rest] });
	assert.match(sent, /<said by="Ben" message="1" pressed="true">/);
	assert.match(sent, /<said by="Carl" message="2">/);
	assert.match(sent, /pressed="true": an agent wrote the words/);
	await delivered({ send });
	assert.ok(!sent.includes("pressed"));
});

it("is tried again when the session couldn't be reached, and given up after the last try", async () => {
	let tries = 0;
	const failing = (times: number) => () => Effect.suspend(() => (++tries <= times ? down : Effect.void));
	assert.deepEqual((await delivered({ send: failing(AGAIN_MS.length) })).came, ["delivered"]);
	tries = 0;
	assert.deepEqual((await delivered({ send: failing(99) })).came, ["unreachable"]);
	assert.equal(tries, AGAIN_MS.length + 1);
	assert.deepEqual((await delivered({ send: () => Effect.never })).came, ["unreachable"], "each try has its limit");
});

it("that got no answer in time is looked for before it is given up, for as long as a try", async () => {
	const send = () => Effect.never;
	assert.deepEqual((await delivered({ send, isPlaced: () => Effect.succeed(true) })).came, ["delivered"]);
	assert.deepEqual((await delivered({ send, isPlaced: () => down })).came, ["unreachable"]);
	assert.deepEqual((await delivered({ send, isPlaced: () => Effect.never })).came, ["unreachable"]);
});

it("is not tried again once Pi Roam refused it", async () => {
	let tries = 0;
	const send = () =>
		Effect.suspend(() => {
			tries++;
			return Effect.fail(new RoamError({ cause: forbidden("no") }));
		});
	assert.deepEqual([(await delivered({ send })).came, tries], [["unreachable"], 1]);
	const archived = await delivered({ send, isArchived: () => Effect.succeed(true) });
	assert.deepEqual(archived.came, ["archived"], "the refusal may come before the lost Send does");
	assert.deepEqual((await delivered({ send, isArchived: () => down })).came, ["unreachable"]);
});

it("is not placed for someone who may not send there, or no longer may, nor in an archived session", async () => {
	const never = () => Effect.die("sent");
	const maySend = () => Effect.succeed(false);
	assert.deepEqual((await delivered({ maySend, send: never })).came, ["no-send"]);
	assert.deepEqual((await delivered({ maySend, send: never, isArchived: () => Effect.succeed(true) })).came, [
		"archived",
	]);
	const lost = () => Effect.void;
	assert.deepEqual((await delivered({ lost, send: () => Effect.never })).came, ["no-send"]);
	const archived = await delivered({ lost, send: () => Effect.never, isArchived: () => Effect.succeed(true) });
	assert.deepEqual(archived.came, ["archived"], "an archive takes everyone's Send");
});

it("has what became of it stored, also when that fails at first", async () => {
	const came: string[] = [];
	let tries = 0;
	const storing = (what: string) =>
		Effect.suspend(() => (++tries % 3 === 0 ? Effect.sync(() => void came.push(what)) : down));
	await delivered({ delivered: () => storing("delivered") });
	await delivered({ maySend: () => Effect.succeed(false), notDelivered: (_letter, reason) => storing(reason) });
	assert.deepEqual(came, ["delivered", "no-send"]);
});
