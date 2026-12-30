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
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { fromRoam, runRoam } from "../../../shared/roam.ts";
import { type Author, type HandleId, HandleKind, HandleMention, type RunCard, type Standing } from "../contract.ts";
import { ACCESS_MS } from "../pace.ts";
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
			Effect.succeed({
				handle: HANDLE,
				name: "builder",
				brief: { instructions: "Hi", model: null },
				model: { provider: ids.thing("p1", HandleKind) as never, model: ids.model("m"), thinking: "off" },
				cap: 5,
				place: ids.workspace("w"),
				placeName: null,
			}),
		begin: () => step("begin").pipe(Effect.as(7)),
		beginAgain: () => Effect.succeed("begun"),
		button: () => Effect.succeed(null),
		threadOf: () => Effect.succeed(0),
		words: () => Effect.succeed([]),
		makeSession: () => step("make").pipe(Effect.as("s1" as SessionId)),
		link: () => step("link"),
		instruct: () => step("instruct"),
		queue: () => step("queue"),
		followUp: () => step("follow up").pipe(Effect.as(8)),
		maySend: () => Effect.succeed(at["no send"] === undefined),
		isArchived: () => Effect.succeed(at["archived"] !== undefined),
		couldNotStart: (root, reason) => Effect.asVoid(step(`could not start ${root}: ${reason}`)),
	});
	const log = ChannelLog.of({
		sent: () => Effect.succeed(null),
		add: () => Effect.die("add"),
		seen: () => step("seen"),
		publish: step("publish"),
	});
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

const run = (standing: Standing, session = "s1" as SessionId | null): RunCard => ({
	root: 3,
	session,
	handle: { handle: HANDLE, name: "builder" },
	startedWith: 3,
	startedBy: { person: "p1" as PersonId, name: "Ann" },
	standing,
	since: 0 as EpochMs,
	reason: "",
	questions: 0,
	wakesAt: null,
	waiting: false,
	declared: { running: "", waitingFor: "" },
});

it("a reply that names the run's handle goes to its session, whether that works, rests or starts", async () => {
	for (const standing of ["starting", "working", "settled", "failed", "stopped"] as const) {
		const { steps, answer } = await posted({}, BACKGROUND_CONTEXT, run(standing));
		assert.deepEqual([steps, answer], [["follow up", "seen", "publish"], 8], standing);
	}
});

it("a reply waits for a session that is being made, and is refused when there is none in time", async () => {
	/** What came of a reply when the run is as `runs` say, one look after the other, and how long that took. */
	const replied = async (...runs: readonly RunCard[]) => {
		let looks = 0;
		const stored: unknown[] = [];
		const kickoff = {
			run: () => Effect.sync(() => runs[Math.min(looks++, runs.length - 1)]),
			maySend: (session: SessionId) => Effect.sync(() => (stored.push(session), true)),
			followUp: () => Effect.succeed(8),
		} as unknown as Kickoff["Service"];
		const log = ChannelLog.of({
			sent: () => Effect.succeed(null),
			add: () => Effect.die("add"),
			seen: () => Effect.void,
			publish: Effect.void,
		});
		const reply = say(ANN, { root: 3, parts: [BUILDER, " go"], audience: "everyone" }).pipe(
			Effect.provideService(ChannelLog, log),
			Effect.provideService(Kickoff, kickoff),
			Effect.catch(({ cause }) => Effect.succeed(cause)),
		);
		return runRoam(
			Effect.gen(function* () {
				const fiber = yield* Effect.forkChild(reply);
				let waited = 0;
				for (; fiber.pollUnsafe() === undefined; waited += 100) {
					assert.ok(waited <= ACCESS_MS, "it ends");
					yield* TestClock.adjust(100);
				}
				return { answer: yield* Fiber.join(fiber), waited, stored };
			}).pipe(Effect.provide(TestClock.layer())),
			BACKGROUND_CONTEXT,
		);
	};
	const making = run("starting", null);
	const late = await replied(making, making, making, run("starting"));
	assert.deepEqual([late.answer, late.stored], [8, ["s1"]]);
	assert.ok(late.waited < ACCESS_MS);
	const never = await replied(making);
	assert.match(JSON.stringify(never.answer), /stillStarting/);
	assert.ok(never.waited >= ACCESS_MS);
	const failed = await replied(making, making, run("could-not-start", null));
	assert.match(JSON.stringify(failed.answer), /tryFromCard/);
	assert.deepEqual([never.stored, failed.stored], [[], []]);
});

it("a reply that can't reach its session is refused by what is in its way, and stored nowhere", async () => {
	const refusals = {
		tryFromCard: await posted({}, BACKGROUND_CONTEXT, run("could-not-start")),
		sessionGone: await posted({}, BACKGROUND_CONTEXT, run("gone")),
		mayNotSend: await posted({ "no send": () => {} }, BACKGROUND_CONTEXT, run("settled")),
		sessionArchived: await posted({ "no send": () => {}, archived: () => {} }, BACKGROUND_CONTEXT, run("stopped")),
	};
	for (const [key, { steps, answer }] of Object.entries(refusals)) {
		assert.match(JSON.stringify(answer), new RegExp(key));
		assert.deepEqual(steps, [], key);
	}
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
