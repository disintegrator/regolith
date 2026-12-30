// What follows a message once it is stored. In memory, where the test says when the caller goes away and what fails.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, type Context, type PersonId, withCancel } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { fromRoam, refusal, runRoam } from "../../../shared/roam.ts";
import { allowance, POSTS_MAX } from "../allowance.ts";
import type { Author, ChannelId } from "../contract.ts";
import { ChannelLog, say, sayAsAgent } from "../posting.ts";
import { Kickoff } from "../starting.ts";

const ANN: Author = { kind: "person", person: "p1" as PersonId, name: "Ann" };

/** No message here names a handle. */
const NO_KICKOFF = {} as Kickoff["Service"];

const post = (log: ChannelLog["Service"], ctx: Context) =>
	runRoam(
		say(ANN, { root: 0, parts: ["Hi"], audience: "everyone" }).pipe(
			Effect.provideService(ChannelLog, log),
			Effect.provideService(Kickoff, NO_KICKOFF),
		),
		ctx,
	);
/** A call of Pi Roam's: it takes a turn of the event loop, and fails once its context is aborted. */
const call = (done: () => void) =>
	fromRoam(async (ctx) => {
		await new Promise(setImmediate);
		ctx.abortSignal?.throwIfAborted();
		done();
	});

it("a message whose author goes away as it is stored is marked and published all the same", async () => {
	const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
	const happened: string[] = [];
	const log = ChannelLog.of({
		sent: () => Effect.succeed(null),
		add: () =>
			call(() => {
				happened.push("stored");
				cancel(new Error("gone"));
			}).pipe(Effect.as(7)),
		seen: (n) => call(() => happened.push(`seen ${n}`)),
		publish: call(() => happened.push("published")),
	});
	await post(log, context).catch(() => {});
	assert.deepEqual(happened, ["stored", "seen 7", "published"]);
});

it("a stored message's number is answered though its mark and its row fail, and both are reported", async (t) => {
	const reported = t.mock.method(console, "error", () => {});
	const log = ChannelLog.of({
		sent: () => Effect.succeed(null),
		add: () => Effect.succeed(7),
		seen: () => Effect.fail(refusal("no mark")),
		publish: Effect.fail(refusal("no row")),
	});
	assert.equal(await post(log, BACKGROUND_CONTEXT), 7);
	assert.equal(reported.mock.callCount(), 2);
});

it("an agent's eleventh post in ten minutes is told when it may again, and one that was refused isn't counted", async () => {
	const author = { kind: "agent", session: ids.session("s1"), handle: "" } as const;
	const posts = allowance();
	let there = true;
	const log = ChannelLog.of({
		sent: () => Effect.succeed(null),
		add: () => Effect.succeed(there ? 7 : 0),
		seen: () => Effect.die("an agent has no mark"),
		publish: Effect.void,
	});
	const sends = (words = "Hi") =>
		runRoam(
			sayAsAgent(author, { root: 1, parts: [words], audience: "everyone" }, posts, "c" as ChannelId).pipe(
				Effect.provideService(ChannelLog, log),
				Effect.provideService(Kickoff, NO_KICKOFF),
			),
			BACKGROUND_CONTEXT,
		);
	there = false;
	await assert.rejects(sends(), /no thread 1/);
	there = true;
	await assert.rejects(sends("word ".repeat(129)), /this one has 129 words/);
	for (let n = 0; n < POSTS_MAX; n++) assert.equal(await sends(), 7);
	await assert.rejects(sends(), /at most 10 messages in 10 minutes in a channel\. Yours may again at 20\d\d-/);
});
