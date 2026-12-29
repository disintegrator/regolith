// Following one session: where its run stands, written as it changes, and a worker that died found out. Effects over a
// `Followed`, which the server makes of what it can hold of the session without waking its worker (`keeper.ts`).
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { RoamError } from "../../shared/roam.ts";
import { LOOK_MS, QUIET_MS } from "./pace.ts";
import { type FollowedRun, reasonOf } from "./run-rows.ts";
import { type Known, standOf } from "./standing.ts";

/** What there is of a session's worker: `none` while it sleeps or after it died, `failed` when it can't run. */
export type Worker = "alive" | "none" | "failed";

/** What the server sees of the session: what is known of it, or that nobody can hold it any more. */
export type Sight = { readonly kind: "known"; readonly known: Known } | { readonly kind: "archived" };

export class Followed extends Context.Service<
	Followed,
	{
		readonly run: Effect.Effect<FollowedRun | null, RoamError>;
		/** What is seen now, then each change. */
		readonly sights: Stream.Stream<Sight, RoamError>;
		/** How many of `requests` are open to people now, then each change. */
		open(requests: readonly string[]): Stream.Stream<number, RoamError>;
		/** Whether message `n` is in the transcript. It wakes the worker. */
		hasTaken(run: FollowedRun, n: number): Effect.Effect<boolean, RoamError>;
		takenUp(n: number): Effect.Effect<void, RoamError>;
		/** The message that starts the run is there after all. */
		started(run: FollowedRun): Effect.Effect<void, RoamError>;
		/** Writes where the run stands by the `told`th facts; false: there are newer ones, and nothing was written. */
		stand(standing: FollowedRun["standing"], reason: string, told: number): Effect.Effect<boolean, RoamError>;
		/** Writes that the run stopped, since its session is archived, whatever its worker told. */
		readonly shut: Effect.Effect<void, RoamError>;
		readonly worker: Effect.Effect<Worker>;
		/** Uses the session once, which starts a worker for it. */
		readonly wake: Effect.Effect<void, RoamError>;
	}
>()("regolith.channels/Followed") {}

/**
 * Follows the session until its run has come to an end for now: whatever its worker tells next has it followed again.
 * `lookNow`: its worker is looked for at once, for a server that just started knows nothing of it.
 */
export const follow = Effect.fnUntraced(function* (lookNow: boolean) {
	const session = yield* Followed;
	yield* session.sights.pipe(
		Stream.switchMap((sight) =>
			sight.kind === "archived"
				? Stream.fromEffect(archived)
				: opened(sight.known).pipe(
						Stream.switchMap((open) => Stream.fromEffect(react(sight.known, open, lookNow))),
					),
		),
		Stream.takeUntil((ended) => ended),
		Stream.runDrain,
	);
});

/** How many of the questions the worker told of are open: one answered while it sleeps is told only once it wakes. */
const opened = ({ facts }: Known): Stream.Stream<number, RoamError, Followed> =>
	facts === null || facts.open.length === 0
		? Stream.succeed(0)
		: Stream.unwrap(Effect.map(Followed, (session) => session.open(facts.open.map(({ request }) => request))));

/** Does what `known` asks for; answers whether the run has come to an end. A newer sight interrupts it. */
const react = Effect.fnUntraced(function* (known: Known, open: number, lookNow: boolean) {
	const session = yield* Followed;
	const run = yield* session.run;
	if (run === null || run.standing === "gone") return true;
	const told = known.facts?.told ?? 0;
	if (run.standing === "starting") return true; // Delivering its message has it followed.
	if (run.standing === "could-not-start") {
		// The try that failed to answer may have placed the message.
		if (told === 0 || !(yield* session.hasTaken(run, run.startedWith))) return true;
		yield* session.started(run);
	}
	const stand = standOf(known, open);
	switch (stand) {
		case "needs-you":
			yield* session.stand("needs-you", reasonOf({ questions: open, wakesAt: null }), told);
			return yield* Effect.never;
		case "working":
			yield* session.stand("working", reasonOf({ questions: open, wakesAt: known.facts?.wakeAt ?? null }), told);
			return yield* lookAfter(told, lookNow);
		case "failed":
		case "stopped":
			// Of a run that ended before the newest message was sent, or with it: the message is on its way, or waits.
			if (!(yield* nothingAsked(run))) yield* Effect.sleep(QUIET_MS).pipe(Effect.andThen(nothingAsked(run)));
			return yield* session.stand(stand, known.summary.reason ?? "", told);
		case "quiet":
			yield* Effect.sleep(QUIET_MS);
			yield* nothingAsked(run);
			return yield* session.stand("settled", "", told);
	}
});

/** Whether the agent has read all that was asked of it. What it hasn't, the card says is waiting. */
const nothingAsked = Effect.fnUntraced(function* (run: FollowedRun) {
	if (run.asked === 0) return true;
	const session = yield* Followed;
	if (!(yield* session.hasTaken(run, run.asked))) return false;
	yield* session.takenUp(run.asked);
	return true;
});

/** Looks now and then whether the session still has a worker: one that was killed at work is started by nobody else. */
const lookAfter = Effect.fnUntraced(function* (told: number, now: boolean) {
	const session = yield* Followed;
	if (!now) yield* Effect.sleep(LOOK_MS);
	for (;;) {
		if ((yield* session.worker) !== "alive") {
			yield* Effect.ignore(session.wake);
			if ((yield* session.worker) === "failed" && (yield* session.stand("failed", "worker", told))) return true;
		}
		yield* Effect.sleep(LOOK_MS);
	}
});

/** Nobody holds an archived session: its run stands still. Once restored, its worker tells how it goes on. */
const archived = Effect.gen(function* () {
	const session = yield* Followed;
	yield* session.shut;
	return true;
});
