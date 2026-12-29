// What a session's worker tells of it, in memory: its harness and the server that listens are the test's.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { NativeWatchable } from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { RoamError } from "../../../shared/roam.ts";
import type { WorkerFacts } from "../own.ts";
import { watchSession, WorkerSession } from "../watching.ts";

/** A live value that the test sets. */
function live<T>(value: T) {
	const listeners = new Set<(value: T) => void>();
	const source = {
		get value() {
			return value;
		},
		watch: async () => {
			let listener: ((value: T) => void) | undefined;
			return {
				value,
				start: (tell: (call: { kind: "value"; value: T }) => void) => {
					listener = (next) => tell({ kind: "value", value: next });
					listeners.add(listener);
				},
				stop: async () => {
					if (listener !== undefined) listeners.delete(listener);
				},
				closed: new Promise(() => {}),
			};
		},
	} as unknown as NativeWatchable<T>;
	const set = (next: T) => {
		value = next;
		for (const listener of listeners) listener(next);
	};
	return { source, set };
}

/** The follower's own turns, of which a change takes several. */
const settle = Effect.promise(async () => {
	for (let turn = 0; turn < 10; turn++) await new Promise(setImmediate);
});

/** A worker whose session is watched while `steps` run; whether each telling said that work was done. */
async function watched(
	steps: (worker: {
		readonly active: (now: boolean) => void;
		readonly followed: (now: boolean) => void;
		readonly told: boolean[];
		readonly state: { server: "there" | "down" | "silent" };
		/** Watches, as Pi Roam does again after a failure. */
		readonly watch: Effect.Effect<Fiber.Fiber<void, RoamError>>;
	}) => Effect.Effect<void>,
) {
	const active = live(false);
	const followed = live(false);
	const told: boolean[] = [];
	const state = { server: "there" as "there" | "down" | "silent" };
	const session = WorkerSession.of({
		followed: followed.source,
		harness: live({ active: active.source, deadline: live({}).source }).source,
		work: { seen: 0, told: 0 },
		openRequests: Effect.succeed([]),
		tell: ({ worked }: WorkerFacts) =>
			Effect.suspend(() => {
				if (state.server === "silent") return Effect.never;
				if (state.server === "down") return Effect.fail(new RoamError({ cause: new Error("down") }));
				told.push(worked);
				return Effect.void;
			}),
	});
	const watch = Effect.forkDetach(Effect.provideService(watchSession, WorkerSession, session)).pipe(
		Effect.tap(() => settle),
	);
	await Effect.runPromise(steps({ active: active.set, followed: followed.set, told, state, watch }));
}

it("says that work was done only when some was, also before anybody asked", () =>
	watched(
		Effect.fnUntraced(function* ({ active, followed, told, watch }) {
			const fiber = yield* watch;
			active(true);
			active(false);
			yield* settle;
			assert.deepEqual(told, []);
			followed(true);
			yield* settle;
			assert.equal(told[0], true);
			told.length = 0;
			followed(false);
			followed(true);
			yield* settle;
			assert.deepEqual(told, [false], "it is said once");
			yield* Fiber.interrupt(fiber);
		}),
	));

it("says it again when the server gave no answer", () =>
	watched(
		Effect.fnUntraced(function* ({ active, followed, told, state, watch }) {
			followed(true);
			const first = yield* watch;
			told.length = 0;
			state.server = "silent";
			active(true);
			active(false);
			yield* settle;
			yield* Fiber.interrupt(first);
			state.server = "there";
			const second = yield* watch;
			assert.equal(told[0], true);
			yield* Fiber.interrupt(second);
		}),
	));

it("says that work was done after a failure, since nobody watched until it is watched again", () =>
	watched(
		Effect.fnUntraced(function* ({ active, followed, told, state, watch }) {
			state.server = "down";
			followed(true);
			const first = yield* watch;
			assert.ok(first.pollUnsafe() !== undefined, "the watcher ends");
			active(true);
			active(false);
			state.server = "there";
			const second = yield* watch;
			assert.equal(told[0], true);
			yield* Fiber.interrupt(second);
		}),
	));
