// A wake's way to its seat, and a worker started again, in memory: the rules are the real ones, and the test says what Pi
// answers when. That Pi's workers do as they are asked is team-work.test.ts's.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, type EpochMs, type PersonId, type SessionId } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { refusal, runRoam } from "../../../shared/roam.ts";
import { allowance } from "../allowance.ts";
import type { ChannelId } from "../contract.ts";
import { DELIVERY_MS } from "../pace.ts";
import { TEAM_ACTS } from "../team-rows.ts";
import * as T from "../team-rules.ts";
import { delivered, goOnWith, RESTARTS_MAX, RESTARTS_MS, Waking } from "../team-waking.ts";

const NEVER = 0 as EpochMs;
const SAM = { person: "sam" as PersonId, name: "Sam" };
const THREAD = { channel: "c" as ChannelId, root: 7 };
const WAKE = { ...THREAD, goal: 1, work: 1, attempt: 1 };
const CHAIR = "s-f" as SessionId;

/** A team whose facilitator is to be woken for its goal. `at` does something as a step comes. */
function world(at: Record<string, (team: T.Team) => unknown> = {}, tools = [true]) {
	const did: string[] = [];
	const team: T.Team = {
		now: 100 as EpochMs,
		team: {
			...THREAD,
			goal: 1,
			project: ids.workspace("p"),
			startedWith: 7,
			startedBy: SAM,
			startedAt: NEVER,
			goalAt: NEVER,
			deadline: NEVER,
			wokenAt: NEVER,
			dispatch: "open",
			pausedBy: null,
			pausedWhy: "",
			pausedAt: NEVER,
			input: 7,
			outcome: "none",
			endedBy: null,
			endedAt: NEVER,
			answer: 0,
			finish: null,
			recheckedBy: "now",
			assigned: 0,
			turns: 0,
			reminders: 0,
		},
		seats: [
			{
				...T.newSeat({
					seat: T.FACILITATOR,
					role: T.FACILITATOR,
					handle: "",
					handleName: "Facilitator",
					instructions: "",
					briefVersion: 1,
					model: null,
				}),
				session: CHAIR,
				conversation: "1",
				setup: "ready",
			},
		],
		works: [],
		texts: [],
		wakes: [],
		questions: [],
		said: [],
		events: [],
	};
	T.go(team, "The goal.");
	const step = <A>(name: string, answer: A) =>
		Effect.suspend(() => {
			did.push(name);
			const failure = at[name]?.(team);
			return failure instanceof Error ? Effect.fail(refusal(failure.message)) : Effect.succeed(answer);
		});
	let looks = 0;
	const waking = Waking.of({
		boot: "now",
		team: () => Effect.sync(() => structuredClone(team)),
		act: (_thread, act, args) =>
			Effect.sync(() => {
				did.push(act);
				return (TEAM_ACTS[act] as (team: T.Team, ...args: readonly unknown[]) => never)(team, ...args);
			}),
		look: () => {
			looks++;
			const lost = at[`look ${looks}`]?.(team) === "lost" ? [{ ...SAM, right: "send", seat: T.FACILITATOR }] : [];
			return Effect.succeed({ away: [], lost });
		},
		start: () => step("start", undefined),
		hasTools: () => Effect.sync(() => (tools.length > 1 ? tools.shift()! : tools[0]!)),
		tools: () => (at["no tools"] === undefined ? step("tools", undefined) : Effect.never),
		send: () => step("send", undefined),
	});
	return {
		did,
		team,
		run: <A>(effect: Effect.Effect<A, never, Waking>) =>
			runRoam(Effect.provideService(effect, Waking, waking), BACKGROUND_CONTEXT),
		restart: (restarts: ReturnType<typeof allowance>) =>
			runRoam(Effect.provideService(goOnWith(THREAD, CHAIR, restarts), Waking, waking), BACKGROUND_CONTEXT),
		wakes: () => team.wakes.map(({ state }) => state),
		shows: () => team.events.filter(({ open }) => open).map(({ about, who }) => `${about} ${who}`.trim()),
	};
}

it("a wake goes once its seat's worker has its tools, and is written down before it goes", async () => {
	const w = world({}, [false, false, true]);
	await w.run(delivered(WAKE));
	// The first worker was gone again before it had them.
	assert.deepEqual(w.did, ["start", "tools", "start", "tools", "woken", "send"]);
	assert.deepEqual([w.wakes(), w.shows()], [["sent"], []]);
});

for (const [when, at, did] of [
	["before its worker starts", { "look 1": () => "lost" }, ["pauseFor", "wakeHeld"]],
	["before the wake goes", { "look 2": () => "lost" }, ["start", "tools", "pauseFor", "wakeHeld"]],
] as [string, Parameters<typeof world>[0], string[]][])
	it(`a right lost ${when} stops it there, and holds it`, async () => {
		const w = world(at, [false, true]);
		await w.run(delivered(WAKE));
		assert.deepEqual([w.did, w.wakes(), w.shows()], [did, ["held"], ["right-lost:send Sam"]]);
	});

it("a pause while its worker starts holds it, and one that is over or another attempt goes nowhere", async () => {
	const w = world({ start: (team) => T.pause(team, SAM) }, [false, true]);
	await w.run(delivered(WAKE));
	assert.deepEqual([w.did.includes("send"), w.wakes()], [false, ["held"]]);
	const over = world();
	T.cancel(over.team, SAM);
	await over.run(delivered(WAKE));
	const other = world();
	await other.run(delivered({ ...WAKE, attempt: 2 }));
	const goal = world();
	await goal.run(delivered({ ...WAKE, goal: 2 }));
	assert.deepEqual([over.did, other.did, goal.did], [["wakeHeld"], ["wakeHeld"], ["wakeHeld"]]);
});

it("one that can't be sent is failed and shown, whether Pi refuses it or never answers", async (t) => {
	t.mock.method(console, "error", () => {});
	const w = world({ send: () => new Error("no") });
	await w.run(delivered(WAKE));
	assert.deepEqual([w.wakes(), w.shows()], [["failed"], ["undelivered failed"]]);
	const silent = world({ "no tools": () => {} }, [false]);
	await silent.run(
		Effect.gen(function* () {
			const fiber = yield* Effect.forkChild(delivered(WAKE));
			yield* TestClock.adjust(DELIVERY_MS + 1);
			yield* Fiber.join(fiber);
		}).pipe(Effect.provide(TestClock.layer())),
	);
	assert.deepEqual([silent.wakes(), silent.shows()], [["failed"], ["undelivered timeout"]]);
});

it("a worker that is gone is started again a few times, then a person sees it; one with nothing to do or stopped never", async () => {
	const w = world();
	const restarts = allowance(RESTARTS_MAX, RESTARTS_MS);
	await w.restart(restarts);
	assert.deepEqual(w.did, [], "its wake is still to go");
	const seat = w.team.seats[0]!;
	seat.now = "running";
	for (let again = 0; again <= RESTARTS_MAX; again++) await w.restart(restarts);
	assert.deepEqual([w.did, w.shows()], [["start", "start", "start", "unreachable"], ["unreachable"]]);
	T.told(w.team, CHAIR, { now: "running", quiet: false, asks: [], stops: 1, at: 200 as EpochMs }, "now");
	await w.restart(allowance(RESTARTS_MAX, RESTARTS_MS));
	assert.equal(w.did.length, 4, "a person stopped it");
	const failing = world({ start: () => new Error("no process") });
	failing.team.seats[0]!.now = "running";
	await failing.restart(restarts);
	assert.deepEqual(failing.shows(), ["unreachable"]);
});
