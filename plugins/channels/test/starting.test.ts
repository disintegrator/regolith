// A run begun has an end known, whatever fails on the way and whoever goes away. In memory, where the test says which
// step fails; the steps themselves are kickoff.test.ts's.
import assert from "node:assert/strict";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT,
	type Context,
	type EpochMs,
	forbidden,
	type PersonId,
	type SessionId,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { fromRoam, runRoam } from "../../../shared/roam.ts";
import { type Author, type HandleId, HandleKind, HandleMention, type RunCard, type Standing } from "../contract.ts";
import { ChannelLog, say } from "../posting.ts";
import { handlesIn, Kickoff, sessionName } from "../starting.ts";

const ANN: Author = { kind: "person", person: "p1" as PersonId, name: "Ann" };
const HANDLE: HandleId = ids.thing("h1", HandleKind);
const BUILDER = mentionPart(HandleMention, { workspace: ids.workspace("w"), thing: HANDLE }, "builder");

/** A call of Pi Roam's: it takes a turn of the event loop, and fails once its context is aborted. */
const call = <A>(done: () => A) =>
	fromRoam(async (ctx) => {
		await new Promise(setImmediate);
		ctx.abortSignal?.throwIfAborted();
		return done();
	});

/**
 * Posts a message that names the handle, each step of its start noted, `at` run as the step of that name is taken: in
 * the thread that has `run`, or at the top level.
 */
async function posted(
	at: Partial<Record<string, () => void>>,
	ctx: Context = BACKGROUND_CONTEXT,
	run: RunCard | null = null,
) {
	const steps: string[] = [];
	const step = (name: string) =>
		call(() => {
			at[name]?.();
			steps.push(name);
		});
	const kickoff = Kickoff.of({
		run: () => (at["look"] === undefined ? Effect.succeed(run) : call(at["look"]).pipe(Effect.as(run))),
		named: () => Effect.succeed("builder"),
		ready: () =>
			Effect.succeed({ handle: HANDLE, name: "builder", brief: { instructions: "Hi", model: null }, cap: 5 }),
		begin: () => step("begin").pipe(Effect.as(7)),
		beginAgain: () => Effect.succeed("begun"),
		words: () => Effect.succeed([]),
		makeSession: () => step("make").pipe(Effect.as("s1" as SessionId)),
		link: () => step("link"),
		instruct: () => step("instruct"),
		queue: () => step("queue"),
		isArchived: () => Effect.succeed(false),
		couldNotStart: (root, reason) => Effect.asVoid(step(`could not start ${root}: ${reason}`)),
	});
	const log = ChannelLog.of({ add: () => Effect.die("add"), seen: () => step("seen"), publish: step("publish") });
	const answer = await runRoam(
		say(ANN, { root: run?.root ?? 0, parts: [BUILDER, " go"], audience: "everyone" }).pipe(
			Effect.provideService(ChannelLog, log),
			Effect.provideService(Kickoff, kickoff),
		),
		ctx,
	).catch((error: unknown) => error);
	return { steps, answer };
}

const TOLD = ["begin", "seen", "publish"];

it("goes on to its end when its author goes away once it has begun", async () => {
	const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
	const { steps } = await posted({ begin: () => cancel(new Error("gone")) }, context);
	assert.deepEqual(steps, [...TOLD, "make", "link", "instruct", "queue"]);
});

it("answers the message's number when the work can't start, and the run says why", async (t) => {
	const reported = t.mock.method(console, "error", () => {});
	const refuse = () => {
		throw forbidden("no");
	};
	const refused = await posted({ make: refuse });
	assert.deepEqual([refused.answer, refused.steps], [7, [...TOLD, "could not start 7: refused"]]);
	assert.equal(reported.mock.callCount(), 0, "a refusal is an answer");
	const broken = await posted({
		instruct: () => {
			throw new Error("a bug");
		},
	});
	assert.deepEqual([broken.answer, broken.steps], [7, [...TOLD, "make", "link", "could not start 7: interrupted"]]);
	assert.equal(reported.mock.callCount(), 1);
	const unseen = await posted({
		make: refuse,
		look: () => {
			throw new Error("down");
		},
	});
	assert.deepEqual(unseen.steps, [...TOLD, "could not start 7: refused"], "a look that fails keeps it from nothing");
});

it("sends the author of a reply where the work goes on: the card, or a new thread once the session is gone", async () => {
	const run = (standing: Standing): RunCard => ({
		root: 3,
		session: null,
		handle: { handle: HANDLE, name: "builder" },
		startedWith: 3,
		startedBy: { person: "p1" as PersonId, name: "Ann" },
		standing,
		since: 0 as EpochMs,
		reason: "",
		questions: 0,
		wakesAt: null,
		waiting: false,
	});
	const unstarted = await posted({}, BACKGROUND_CONTEXT, run("could-not-start"));
	assert.match(JSON.stringify(unstarted.answer), /tryFromCard/);
	const gone = await posted({}, BACKGROUND_CONTEXT, run("gone"));
	assert.match(JSON.stringify(gone.answer), /sessionGone/);
	assert.deepEqual([...unstarted.steps, ...gone.steps], [], "nothing is stored");
});

it("names a handle by its id alone, once however often, and nothing by a subject that is none", () => {
	const forged = { ...BUILDER, label: "someone else" };
	const broken = { ...BUILDER, subject: { thing: 4 } };
	const other = { ...BUILDER, type: "a.b" } as unknown as SendPart;
	assert.deepEqual(handlesIn(["@builder ", BUILDER, forged, broken, other]), [HANDLE]);
});

it("names the session after the first line said, without the handle", () => {
	assert.equal(sessionName([BUILDER, ", fix  the filter\nIt drops rows"], "builder"), "fix the filter");
	assert.equal(sessionName(["ok ", BUILDER, ": do it"], "builder"), "ok: do it");
	assert.equal(sessionName([BUILDER, " "], "builder"), "@builder");
	assert.equal(sessionName([BUILDER, ` ${"x".repeat(80)}`], "builder"), `${"x".repeat(59)}…`);
});
