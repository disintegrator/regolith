// A live value as a stream, over a source the test drives: when it ends and how, no server can be told.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, type NativeWatchable, withCancel } from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { runRoam } from "../roam.ts";
import { valuesOf } from "../watching.ts";

type Handle = Awaited<ReturnType<NativeWatchable<number>["watch"]>>;
type End = Awaited<Handle["closed"]>;

/** A value that tells its watchers what the test sets, and how its watch ended. */
function source(first: number) {
	let value = first;
	let tell: Parameters<Handle["start"]>[0] | undefined;
	const closed = Promise.withResolvers<End>();
	const watchable: NativeWatchable<number> = {
		get value() {
			return value;
		},
		watch: async (ctx) => {
			ctx.abortSignal?.addEventListener("abort", () => closed.resolve({ kind: "aborted" }));
			return {
				value,
				start: (listener) => {
					tell = listener;
				},
				stop: async () => {
					closed.resolve({ kind: "stopped" });
					return closed.promise;
				},
				closed: closed.promise,
			};
		},
	};
	return {
		watchable,
		closed: closed.promise,
		set: (next: number) => {
			value = next;
			void tell?.({ kind: "value", value: next }, BACKGROUND_CONTEXT);
		},
		fail: () => void tell?.({ kind: "failed", error: new Error("for now") }, BACKGROUND_CONTEXT),
		end: (end: End) => closed.resolve(end),
	};
}

/** Runs the stream of `watchable`, calling `on` with each value; the values once it ended. */
const collect = (watchable: NativeWatchable<number>, on: (value: number) => void, ctx = BACKGROUND_CONTEXT) =>
	runRoam(
		valuesOf(watchable).pipe(
			Stream.tap((value) => Effect.sync(() => on(value))),
			Stream.runCollect,
		),
		ctx,
	);

it("gives the value now and each new one, past a failure, until the source ends", async () => {
	const { watchable, set, fail, end } = source(1);
	const got = await collect(watchable, (value) => {
		if (value === 1) {
			fail();
			set(2);
			set(3);
		} else if (value === 3) end({ kind: "ended" });
	});
	assert.deepEqual(got, [1, 2, 3]);
});

it("fails as the source fails for good", async () => {
	const { watchable, end } = source(1);
	const reason = new Error("gone");
	await assert.rejects(
		collect(watchable, () => end({ kind: "failed", error: reason })),
		(thrown) => thrown === reason,
	);
});

it("stops watching when its call aborts", async () => {
	const { watchable, closed } = source(1);
	const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
	await assert.rejects(collect(watchable, () => cancel(new Error("enough")), context));
	assert.notEqual((await closed).kind, "ended");
});
