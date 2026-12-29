// A live value of Pi Roam's as a Stream. Apart from `roam.ts`, so that a page that watches nothing this way doesn't
// download Effect's streams.
import type { NativeWatchable } from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { fromRoam, RoamError } from "./roam.ts";

/**
 * The value `source` has now, then each new one, until the source ends or the run's call aborts. A failure the source
 * may recover from is passed over: its next value comes. One for good fails the stream.
 */
export function valuesOf<T>(source: NativeWatchable<T>): Stream.Stream<T, RoamError> {
	return Stream.callback<T, RoamError>((queue) =>
		Effect.gen(function* () {
			const watch = yield* Effect.acquireRelease(
				fromRoam((ctx) => source.watch(ctx)),
				(held) => Effect.promise(() => held.stop()),
			);
			yield* Effect.sync(() => {
				Queue.offerUnsafe(queue, watch.value);
				watch.start(async (call) => {
					if (call.kind === "value") Queue.offerUnsafe(queue, call.value);
				});
			});
			const end = yield* Effect.promise(() => watch.closed);
			if (end.kind === "failed" || end.kind === "listener_error") return yield* new RoamError({ cause: end.error });
			return yield* Queue.end(queue);
		}),
	);
}
