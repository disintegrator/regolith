// Following one session: where its run stands, written as it changes, and a worker that died found out. Effects over a
// `Followed`, which the server makes of what it can hold of the session without waking its worker (`keeper.ts`).
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import type { RoamError } from "../../shared/roam.ts";
import { conclude, type Conclusion, placed } from "./answers.ts";
import { LOOK_MS, QUIET_MS } from "./pace.ts";
import { type FollowedRun, isUntold, reasonOf } from "./run-rows.ts";
import { type Known, standOf } from "./standing.ts";
import type { Telling } from "./telling.ts";

/** What there is of a session's worker: `none` while it sleeps or after it died, `failed` when it can't run. */
export type Worker = "alive" | "none" | "failed";

/** What the server sees of the session: what is known of it, or that nobody can hold it any more. */
export type Sight = { readonly kind: "known"; readonly known: Known } | { readonly kind: "archived" };

/** How a run came to its end. */
export type End = {
	readonly standing: "settled" | "failed" | "stopped";
	readonly reason: string;
	readonly told: number;
	/** What its thread is told, in order; what it was told already is left out. */
	readonly tell: readonly Telling[];
	/** The newest answer read; 0: it did not settle, or gave none. */
	readonly answeredUpTo: number;
	/** The message that was asked last, if the agent has read it, else 0. */
	readonly takenUp: number;
};

export class Followed extends Context.Service<
	Followed,
	{
		readonly run: Effect.Effect<FollowedRun | null, RoamError>;
		/** What is seen now, then each change. */
		readonly sights: Stream.Stream<Sight, RoamError>;
		/** How many of `requests` are open to people now, then each change. */
		open(requests: readonly string[]): Stream.Stream<number, RoamError>;
		/**
		 * The inputs and the agent's messages of the main conversation that the run hasn't come to an end with, oldest
		 * first. It wakes the worker.
		 */
		heard(run: FollowedRun): Effect.Effect<readonly EntryRecord[], RoamError>;
		/** The message that starts the run is there after all. */
		started(run: FollowedRun): Effect.Effect<void, RoamError>;
		/** Writes where the run stands by the `told`th facts; false: there are newer ones, and nothing was written. */
		stand(standing: FollowedRun["standing"], reason: string, told: number): Effect.Effect<boolean, RoamError>;
		/** Writes how the run came to its end and tells its thread, at once; false as `stand`. */
		conclude(run: FollowedRun, end: End): Effect.Effect<boolean, RoamError>;
		/** Takes all that was said so far as told, for a run that ended before answers were posted. */
		takeAsTold(said: Pick<Conclusion, "answeredUpTo" | "newest">): Effect.Effect<void, RoamError>;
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
	// Before it goes on, which would look like a run whose end is still to be told.
	if (isUntold(run)) yield* session.takeAsTold(conclude(yield* session.heard(run)));
	const told = known.facts?.told ?? 0;
	if (run.standing === "starting") return true; // Delivering its message has it followed.
	if (run.standing === "could-not-start") {
		// The try that failed to answer may have placed the message.
		if (told === 0 || !placed(yield* session.heard(run), { channel: run.channel, n: run.startedWith })) return true;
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
			// Of a run that ended before the newest message was sent, or with it: that may be about to go on.
			yield* Effect.sleep(QUIET_MS);
			return yield* over(stand, known.summary.reason ?? "", known);
		case "quiet":
			yield* Effect.sleep(QUIET_MS);
			return yield* over("settled", "", known);
	}
});

/** Writes the run's end and tells its thread of it. What the agent hasn't read, the card says is waiting. */
const over = Effect.fnUntraced(function* (standing: End["standing"], reason: string, { summary, facts }: Known) {
	const session = yield* Followed;
	const run = yield* session.run;
	if (run === null) return true;
	const told = facts?.told ?? 0;
	// To read is to wake the worker, which then tells where it stands: with one that sleeps early, that would never end.
	const looked = run.posted !== 0 && run.standing === standing && run.reason === reason;
	if (looked && summary.answeredAt <= run.since && (yield* session.worker) === "none") return true;
	const entries = yield* session.heard(run);
	const { answer, beforeLine, line, answeredUpTo, newest } = conclude(entries);
	const settled = standing === "settled";
	const first = settled ? answer : beforeLine;
	return yield* session.conclude(run, {
		standing,
		reason,
		told,
		tell: [
			...(first === null ? [] : [first]),
			...(settled || !line ? [] : [{ entry: newest, notice: { about: standing, reason } }]),
		],
		// One that failed or stopped may be told to go on in the session: the answer is still the thread's then.
		answeredUpTo: settled ? answeredUpTo : 0,
		takenUp: run.asked !== 0 && placed(entries, { channel: run.channel, n: run.asked }) ? run.asked : 0,
	});
});

/** The run failed since its session has no worker that runs. */
const workerless = Effect.fnUntraced(function* (told: number) {
	const session = yield* Followed;
	const run = yield* session.run;
	if (run === null) return true;
	// Without a worker nobody can read the transcript: whether the thread asked is all there is to go by.
	const tell: Telling[] =
		run.asked === 0 ? [] : [{ entry: Math.max(run.posted, 0) + 1, notice: { about: "failed", reason: "worker" } }];
	return yield* session.conclude(run, {
		standing: "failed",
		reason: "worker",
		told,
		tell,
		answeredUpTo: 0,
		takenUp: 0,
	});
});

/** Looks now and then whether the session still has a worker: one that was killed at work is started by nobody else. */
const lookAfter = Effect.fnUntraced(function* (told: number, now: boolean) {
	const session = yield* Followed;
	if (!now) yield* Effect.sleep(LOOK_MS);
	for (;;) {
		if ((yield* session.worker) !== "alive") {
			yield* Effect.ignore(session.wake);
			if ((yield* session.worker) === "failed" && (yield* workerless(told))) return true;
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
