// What a session's worker watches for the channel that started it. An Effect over `WorkerSession`, which the worker
// facet makes of Pi Roam's registries (`worker.ts`).
import { type EpochMs, epochNow, type NativeWatchable } from "@earendil-works/pi-roam/v1";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { RoamError } from "../../shared/roam.ts";
import { valuesOf } from "../../shared/watching.ts";
import type { WorkerFacts } from "./own.ts";

/** What of the open harness is watched (`OpenHarness`). */
export type Working = {
	readonly active: NativeWatchable<boolean>;
	readonly deadline: NativeWatchable<{ readonly wakeAt?: EpochMs | undefined }>;
};

export class WorkerSession extends Context.Service<
	WorkerSession,
	{
		readonly followed: NativeWatchable<boolean>;
		readonly harness: NativeWatchable<Working | undefined>;
		readonly openRequests: Effect.Effect<WorkerFacts["open"], RoamError>;
		/** How often work was seen to start, and how many of these the server knows of. It outlives a watcher that failed. */
		readonly work: { seen: number; told: number };
		tell(facts: WorkerFacts): Effect.Effect<void, RoamError>;
	}
>()("regolith.channels/WorkerSession") {}

/**
 * Tells the server the session's facts, now and whenever work starts, ends or sleeps. Requests have no live value here:
 * they are read at each of those, since an agent raises one from a tool call and its settlement wakes the agent.
 */
export const watchSession = Effect.gen(function* () {
	const session = yield* WorkerSession;
	const { work } = session;
	// Watched before the server says that it wants to know: what runs until then may be over by then.
	const changes = valuesOf(session.harness).pipe(
		Stream.switchMap((harness) =>
			harness === undefined
				? Stream.empty
				: Stream.merge(
						valuesOf(harness.active).pipe(
							Stream.tap((active) => Effect.sync(() => void (work.seen += active ? 1 : 0))),
						),
						valuesOf(harness.deadline),
					).pipe(Stream.map(() => harness)),
		),
		Stream.zipLatest(valuesOf(session.followed)),
		Stream.filter(([, followed]) => followed),
	);
	const tell = Effect.fnUntraced(function* (harness: Working) {
		const { seen } = work;
		const active = harness.active.value;
		const now = { active, wakeAt: harness.deadline.value.wakeAt ?? null, at: epochNow() };
		const open = yield* session.openRequests;
		yield* session.tell({ ...now, open, worked: active || seen > work.told });
		// Not before: told to nobody, it is still to be said.
		work.told = seen;
	});
	yield* Stream.runForEach(changes, ([harness]) => tell(harness)).pipe(
		// Until it is watched again, work may start and end unseen.
		Effect.tapError(() =>
			Effect.sync(() => {
				work.seen++;
			}),
		),
	);
});
