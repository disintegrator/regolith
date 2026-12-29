// Following a session, in memory: what is seen of it and what its transcript holds are the test's, and so is the clock,
// so the plugin's waits cost nothing. What a real session shows is followed.test.ts's.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type { ChannelId } from "../contract.ts";
import { follow, Followed, type Sight, type Worker } from "../following.ts";
import { LOOK_MS, QUIET_MS } from "../pace.ts";
import type { FollowedRun } from "../run-rows.ts";
import { answer, helper, message, typed } from "./entries.ts";

type Summary = Extract<Sight, { kind: "known" }>["known"]["summary"];
type Facts = NonNullable<Extract<Sight, { kind: "known" }>["known"]["facts"]>;

const IDLE: Summary = { run: "idle", busy: 0, answeredAt: ids.epochMs(10) };
const BUSY: Summary = { run: "busy", busy: 1, answeredAt: ids.epochMs(0) };
const STOPPED: Summary = { ...IDLE, run: "stopped", reason: "aborted" };
const FACTS: Facts = { active: false, wakeAt: null, open: [], at: ids.epochMs(20), incarnation: "i", told: 3 };
const known = (summary: Summary, facts: Partial<Facts> | null = {}): Sight => ({
	kind: "known",
	known: { summary, facts: facts === null ? null : { ...FACTS, ...facts } },
});

/** A session under the test's hands, followed while `steps` run; what was written of its run. */
async function followed(
	steps: (session: {
		readonly see: (sight: Sight) => Effect.Effect<void>;
		readonly wait: (ms: number) => Effect.Effect<void>;
		readonly written: string[];
		readonly ended: Effect.Effect<boolean>;
		state: {
			worker: Worker;
			taken: boolean;
			asked: number;
			standing: FollowedRun["standing"];
			wakes: number;
			newer: boolean;
			posted: number;
			said: readonly EntryRecord[];
			told: string[];
			upTo: number;
			reads: number;
		};
	}) => Effect.Effect<void>,
) {
	const written: string[] = [];
	const state = {
		worker: "alive" as Worker,
		taken: true,
		asked: 1,
		standing: "working" as FollowedRun["standing"],
		wakes: 0,
		newer: false,
		posted: 0,
		said: [message(1), answer(2, "Done.")] as readonly EntryRecord[],
		told: [] as string[],
		upTo: 0,
		reads: 0,
	};
	await Effect.runPromise(
		Effect.gen(function* () {
			const sights = yield* Queue.unbounded<Sight>();
			const run = Effect.sync(() => ({
				channel: "c" as ChannelId,
				root: 1,
				standing: state.standing,
				reason: "",
				since: ids.epochMs(15),
				startedWith: 1,
				asked: state.asked,
				posted: state.posted,
				settledUpTo: 0,
				handleName: "builder",
			}));
			const session = Followed.of({
				run,
				sights: Stream.fromQueue(sights),
				open: (requests) => Stream.succeed(requests.length),
				heard: () =>
					Effect.sync(() => {
						state.reads++;
						return state.taken ? state.said : [];
					}),
				takeAsTold: ({ newest }) => Effect.sync(() => void (state.posted = newest)),
				conclude: (_run, { standing, reason, tell, takenUp, answeredUpTo }) =>
					Effect.sync(() => {
						if (state.newer) return false;
						if (takenUp !== 0) state.asked = 0;
						state.upTo = answeredUpTo;
						written.push(
							`${standing}${reason === "" ? "" : ` ${reason}`}${state.asked === 0 ? "" : " (waiting)"}`,
						);
						for (const each of tell)
							state.told.push("text" in each ? each.text : `${each.notice.about} ${each.entry}`);
						return true;
					}),
				started: () => Effect.sync(() => void (state.standing = "working")),
				stand: (standing, reason) =>
					Effect.sync(() => {
						if (state.newer) return false;
						const waits = state.asked === 0 || standing === "working" ? "" : " (waiting)";
						written.push(`${standing}${reason === "" ? "" : ` ${reason}`}${waits}`);
						return true;
					}),
				shut: Effect.sync(() => void written.push("shut")),
				worker: Effect.sync(() => state.worker),
				wake: Effect.sync(() => {
					state.wakes++;
				}),
			});
			const fiber = yield* Effect.forkChild(Effect.provideService(follow(false), Followed, session));
			yield* steps({
				// The follower's own turns, of which a sight takes several.
				see: (sight) =>
					Queue.offer(sights, sight).pipe(Effect.andThen(Effect.repeat(Effect.yieldNow, { times: 50 }))),
				wait: (ms) => TestClock.adjust(ms),
				written,
				ended: Effect.sync(() => fiber.pollUnsafe() !== undefined),
				state,
			});
			yield* Fiber.interrupt(fiber);
		}).pipe(Effect.provide(TestClock.layer())),
	);
}

describe("settled", () => {
	it("only once it was quiet long enough", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, written, ended }) {
				yield* see(known(IDLE));
				yield* wait(QUIET_MS - 1);
				assert.deepEqual(written, []);
				yield* see(known(BUSY));
				yield* see(known(IDLE));
				yield* wait(QUIET_MS - 1);
				assert.deepEqual(written, ["working 0 0"]);
				yield* wait(1);
				assert.deepEqual(written, ["working 0 0", "settled"]);
				assert.ok(yield* ended);
			}),
		));

	it("a session whose worker sleeps again is not woken to be read once more, unless it answered since", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, state, ended }) {
				Object.assign(state, { standing: "settled", posted: 2, worker: "none" });
				yield* see(known(IDLE));
				yield* wait(QUIET_MS);
				assert.deepEqual([state.reads, yield* ended], [0, true]);
			}),
		).then(() =>
			followed(
				Effect.fnUntraced(function* ({ see, wait, state }) {
					Object.assign(state, { standing: "settled", posted: 2, worker: "none" });
					yield* see(known({ ...IDLE, answeredAt: ids.epochMs(16) }));
					yield* wait(QUIET_MS);
					assert.equal(state.reads, 1);
				}),
			),
		));

	it("not by facts that are older than the last ones told", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, written, ended, state }) {
				state.newer = true;
				yield* see(known(IDLE));
				yield* wait(QUIET_MS);
				assert.equal(yield* ended, false);
				state.newer = false;
				yield* see(known(IDLE, { told: 4 }));
				yield* wait(QUIET_MS);
				assert.deepEqual(written, ["settled"]);
			}),
		));
});

describe("a message the agent hasn't taken up", () => {
	it("keeps a session that is quiet at work for as long as that may be a delay, and then waits", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, written, state }) {
				state.taken = false;
				yield* see(known(IDLE));
				yield* wait(QUIET_MS - 1);
				assert.deepEqual(written, []);
				yield* wait(1);
				assert.deepEqual(written, ["settled (waiting)"]);
			}),
		));

	it("behind a Stop is said to wait, and the run to have stopped", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, written, state }) {
				state.taken = false;
				yield* see(known(STOPPED));
				assert.deepEqual(written, []);
				yield* wait(QUIET_MS);
				assert.deepEqual(written, ["stopped aborted (waiting)"]);
			}),
		));

	it("is looked for no more once it is found, and a Stop is said once it was quiet", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, written, state }) {
				state.said = [message(1)];
				yield* see(known(STOPPED));
				yield* wait(QUIET_MS - 1);
				assert.deepEqual([written, state.told], [[], []]);
				yield* wait(1);
				assert.deepEqual([written, state.asked, state.told], [["stopped aborted"], 0, ["stopped 1"]]);
			}),
		));
});

describe("a run that could not start", () => {
	it("stays so, unless its message is in the transcript after all", () =>
		followed(
			Effect.fnUntraced(function* ({ see, written, state, ended }) {
				Object.assign(state, { standing: "could-not-start", taken: false });
				yield* see(known(BUSY, { active: true }));
				assert.deepEqual([written, state.standing, yield* ended], [[], "could-not-start", true]);
			}),
		));

	it("is at work once its message is found there", () =>
		followed(
			Effect.fnUntraced(function* ({ see, written, state }) {
				Object.assign(state, { standing: "could-not-start" });
				yield* see(known(BUSY, { active: true }));
				assert.deepEqual([written, state.standing], [["working 0 0"], "working"]);
			}),
		));
});

describe("a worker that is not there while the run is at work", () => {
	it("is started again, looked for only now and then", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, state }) {
				yield* see(known(BUSY, { active: true }));
				state.worker = "none";
				yield* wait(LOOK_MS - 1);
				assert.equal(state.wakes, 0);
				yield* wait(1);
				assert.equal(state.wakes, 1);
				state.worker = "alive";
				yield* wait(LOOK_MS * 3);
				assert.equal(state.wakes, 1);
			}),
		));

	it("is not looked for while a person is asked", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, written, state }) {
				state.worker = "none";
				yield* see(known(BUSY, { open: [{ request: "r", type: "t" }] }));
				yield* wait(LOOK_MS * 2);
				assert.deepEqual([written, state.wakes], [["needs-you 1 0 (waiting)"], 0]);
			}),
		));

	it("that can't run fails it, after one try", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, written, state, ended }) {
				yield* see(known(BUSY, { active: true }));
				state.worker = "failed";
				yield* wait(LOOK_MS);
				assert.deepEqual([written.at(-1), state.wakes, yield* ended], ["failed worker (waiting)", 1, true]);
				assert.deepEqual(state.told, ["failed 1"]);
			}),
		));
});

describe("a thread", () => {
	it("is told nothing of a worker that can't run, if it asked for nothing", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, state }) {
				Object.assign(state, { asked: 0, worker: "failed" });
				yield* see(known(BUSY, { active: true }));
				yield* wait(LOOK_MS);
				assert.deepEqual(state.told, []);
			}),
		));

	it("still gets the answer when what failed goes on: only a settling moves on from what was asked", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, state }) {
				state.said = [message(1), answer(2, "I asked a helper."), helper(3)];
				yield* see(known(STOPPED));
				yield* wait(QUIET_MS);
				assert.deepEqual([state.told, state.upTo], [["stopped 3"], 0]);
			}),
		));

	it("moves on from what was asked once it settled", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, state }) {
				state.said = [message(1), answer(2, "Done."), typed(3)];
				yield* see(known(IDLE));
				yield* wait(QUIET_MS);
				assert.deepEqual([state.told, state.upTo], [["Done."], 2], "not from what came after the answer");
			}),
		));

	it("gets the answer it asked for before the line of what failed after it", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, state }) {
				state.said = [message(1), answer(2, "Done."), message(3, 2)];
				yield* see(known({ ...IDLE, run: "failed", reason: "model_error" }));
				yield* wait(QUIET_MS);
				assert.deepEqual(state.told, ["Done.", "failed 3"]);
			}),
		));

	it("isn't told of a run that ended before anyone looked for its answer, also when someone types there", () =>
		followed(
			Effect.fnUntraced(function* ({ see, wait, state }) {
				Object.assign(state, { standing: "settled", said: [message(1), answer(2, "Old."), typed(3)] });
				yield* see(known(BUSY, { active: true }));
				assert.equal(state.posted, 3);
				yield* wait(QUIET_MS);
				assert.deepEqual(state.told, []);
			}),
		));
});
