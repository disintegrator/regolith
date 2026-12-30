// Getting a seat to work: a wake on its way, and a worker started again. Effects over `Waking`, which the server makes
// (`team-keeper.ts`). A wake says only that there is something: the seat's agent has to claim it, and is told then only if
// it still may be.
import { BACKGROUND_CONTEXT, reportError, type SessionId } from "@earendil-works/pi-roam/v1";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { RoamError } from "../../shared/roam.ts";
import type { Allowance } from "./allowance.ts";
import { DELIVERY_MS, TOOLS_MS } from "./pace.ts";
import { reported } from "./reported.ts";
import type { WakeReady } from "./store.ts";
import type { ActArgs, TeamActs, Thread } from "./team-rows.ts";
import { type Away, type Lost, mayWake, needsWorker, seatNamed, type Team } from "./team-rules.ts";

/** How often a seat's worker is started again, in how long: a session that kills each of its workers isn't fed more. */
export const RESTARTS_MAX = 3;
export const RESTARTS_MS = 10 * 60_000;

export class Waking extends Context.Service<
	Waking,
	{
		readonly boot: string;
		team(thread: Thread): Effect.Effect<Team | null, RoamError>;
		act<A extends keyof TeamActs>(
			thread: Thread,
			act: A,
			args: ActArgs<A>,
		): Effect.Effect<ReturnType<TeamActs[A]> | null, RoamError>;
		/** Which seats are away, and which rights lack for `session` to be told what waits for it, as of now. */
		look(
			team: Team,
			session: SessionId,
		): Effect.Effect<{ readonly away: readonly Away[]; readonly lost: readonly Lost[] }, RoamError>;
		/** Has `session` have a worker, which starts no turn. */
		start(session: SessionId): Effect.Effect<void, RoamError>;
		/** Whether the worker `session` has now has the tools of its role. */
		hasTools(session: SessionId): Effect.Effect<boolean, RoamError>;
		/** Runs until it has, or is gone: which of them is to be asked then. */
		tools(session: SessionId): Effect.Effect<void, RoamError>;
		/**
		 * Places the wake in the seat's conversation, once however often it is sent. `remindedAt`: when it was
		 * found to have left work it claimed undone; 0: this is no reminder.
		 */
		send(
			session: SessionId,
			conversation: string,
			wake: WakeReady,
			remindedAt: number,
		): Effect.Effect<void, RoamError>;
	}
>()("regolith.channels/Waking") {}

/** Sends `wake`, or has the record say what holds it. */
const deliver = Effect.fnUntraced(function* (wake: WakeReady) {
	const waking = yield* Waking;
	/** The seat, if the wake may go out as of now: looked up again each time, for what comes before takes a while. */
	const allowed = Effect.gen(function* () {
		const before = yield* waking.team(wake);
		const seat = seatIn(before, wake);
		if (before === null || seat === undefined || !mayWake(before, wake, waking.boot)) return undefined;
		const { away, lost } = yield* waking.look(before, seat.session);
		if (away.length > 0) yield* waking.act(wake, "awaySeen", [away]);
		if (lost.length > 0) yield* waking.act(wake, "pauseFor", [lost]);
		const now = yield* waking.team(wake);
		return now !== null && mayWake(now, wake, waking.boot) ? seat : undefined;
	});
	const goes = Effect.gen(function* () {
		// Before its worker is started, and again before the wake goes.
		const seat = yield* allowed;
		if (seat === undefined) return false;
		// Its first turn has to know its tools. A worker with nothing to do stops by itself, so it may take another one.
		while (!(yield* waking.hasTools(seat.session))) {
			yield* waking.start(seat.session);
			yield* waking.tools(seat.session).pipe(Effect.timeoutOption(TOOLS_MS));
		}
		if ((yield* allowed) === undefined) return false;
		const its = (yield* waking.team(wake))?.works.find(({ n }) => n === wake.work);
		const remindedAt = its?.state === "claimed" ? its.remindedAt : 0;
		if ((yield* waking.act(wake, "woken", [wake, waking.boot])) !== true) return false;
		yield* waking.send(seat.session, seat.conversation, wake, remindedAt);
		return true;
	});
	const went = yield* goes.pipe(Effect.timeout(DELIVERY_MS));
	// What holds it is in the record, and its going on makes it ready again.
	if (!went) yield* waking.act(wake, "wakeHeld", [wake]);
});

/**
 * Sends a wake. Whoever looks at the team sees one that couldn't be sent: the log alone would leave the work lying. It
 * leaves the list of those that may go out whatever comes of it, so that none stands in another's way.
 */
export const delivered = (wake: WakeReady) =>
	deliver(wake).pipe(
		Effect.asVoid,
		Effect.catch((error) =>
			Effect.gen(function* () {
				reportError(`channels: waking a seat of thread ${wake.root}`, error, BACKGROUND_CONTEXT);
				const why = error._tag === "TimeoutError" ? "timeout" : "failed";
				yield* reported(
					"a wake that couldn't be sent",
					Effect.asVoid((yield* Waking).act(wake, "undelivered", [wake, why])),
				);
			}),
		),
	);

const seatIn = (team: Team | null, { goal, work }: WakeReady) => {
	const its = team?.team.goal !== goal ? undefined : team.works.find(({ n }) => n === work);
	return team === null || its === undefined ? undefined : seatNamed(team, its.seat);
};

/** Has `session` go on where its worker is gone and work was under way: a few times, then a person sees it. */
export const goOnWith = Effect.fnUntraced(function* (thread: Thread, session: SessionId, restarts: Allowance) {
	const waking = yield* Waking;
	const team = yield* waking.team(thread);
	const seat = team?.seats.find((each) => each.session === session);
	if (team === null || seat === undefined || !needsWorker(team, session)) return;
	const shown = waking.act(thread, "unreachable", [session]);
	if (restarts.take(session, thread.channel, yield* Clock.currentTimeMillis) !== undefined) {
		yield* shown;
		return;
	}
	yield* waking.start(session).pipe(
		Effect.timeout(DELIVERY_MS),
		Effect.catch(() => shown),
	);
});
