// What follows a message once it is stored. In memory, where the test says when the caller goes away and what fails.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, type Context, type PersonId, withCancel } from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import { fromRoam, refusal, runRoam } from "../../../shared/roam.ts";
import type { Author } from "../contract.ts";
import { ChannelLog, say } from "../posting.ts";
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
		add: () => Effect.succeed(7),
		seen: () => Effect.fail(refusal("no mark")),
		publish: Effect.fail(refusal("no row")),
	});
	assert.equal(await post(log, BACKGROUND_CONTEXT), 7);
	assert.equal(reported.mock.callCount(), 2);
});
