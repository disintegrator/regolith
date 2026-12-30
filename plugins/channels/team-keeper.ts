// The server's keeper of teams. As a server starts it compares each team that goes on with the sessions and rights there
// are now; nothing is given or sent before that. Then it sends the wakes that may go out, starts a seat's worker again
// that is gone with work under way, and holds a seat whose session is archived, moved or removed.
import {
	contribute,
	type FacetHost,
	type Host,
	int,
	method,
	obj,
	type PiRoamPrincipal,
	type PluginName,
	type Reference,
	SessionId,
	str,
	uuidv7,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { fromRoam, type RoamError, runRoam } from "../../shared/roam.ts";
import { valuesOf } from "../../shared/watching.ts";
import { allowance } from "./allowance.ts";
import { ChannelRow } from "./channel-row.ts";
import { ChannelId } from "./contract.ts";
import { channelsPlugin } from "./plugin.ts";
import { reported } from "./reported.ts";
import { actOnTeam, ChannelStore } from "./store.ts";
import { awayFrom, lostFor, Sight, sight } from "./team-looking.ts";
import { SeatDesk, WakeEntry } from "./team-own.ts";
import type { Thread } from "./team-rows.ts";
import { seatsAtWork, type Team } from "./team-rules.ts";
import { delivered, goOnWith, RESTARTS_MAX, RESTARTS_MS, Waking } from "./team-waking.ts";

export const TeamKeeper = channelsPlugin.local("team-keeper", {
	version: 1,
	params: {},
	members: {
		/** This start of the server, by a name of its own; answered once what the last one left is seen to. */
		boot: method(obj({}), str()),
		/** Follows where the sessions of a thread's team are, from now on. */
		follow: method(obj({ channel: ChannelId, root: int() })),
		/** `worker` of `session` is gone. */
		gone: method(obj({ session: SessionId, worker: str() })),
	},
});

/** How many wakes are on their way at once: each may start a process. */
const AT_ONCE = 20;
/** How many that may go out are seen at once. Whatever comes of one, it leaves this list. */
const SEEN = 200;
/** How many teams are compared at once as the server starts. */
const COMPARED = 5;

export const WAKE_TEXT = "There is something for you in your team. Call `claim` to get it.";

const REMINDER_TEXT =
	"Your turn ended, and what you claimed isn't done: nothing was handed in or given out. Call `claim` to get it again, and see to it, or say why you can't.";

type Reach = {
	readonly host: Pick<Host<PiRoamPrincipal>, "root">;
	readonly store: Reference<typeof ChannelStore>;
	readonly row: Reference<typeof ChannelRow>;
	readonly things: Reference<typeof Things>;
};

export function serveTeamKeeper(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(TeamKeeper, (_params, self) => {
		const store = self.get(ChannelStore, {});
		const row = self.get(ChannelRow, {});
		const things = self.get(Things, {});
		const runtime = self.registry(ServerRuntime);
		const ready = self.liveQuery(store.wakes.ready, {}, { first: SEEN });
		const boot = uuidv7();
		const seenTo = Deferred.makeUnsafe<void, RoamError>();
		const followed = Effect.runSync(Queue.unbounded<Thread>());
		const gone = Effect.runSync(Queue.unbounded<{ session: SessionId; worker: string }>());
		self.onLive((ctx) => {
			const reach: Reach = { host: runtime.value.host, store, row, things };
			const all = Effect.gen(function* () {
				const fibers = yield* FiberMap.make<string>();
				const restarts = allowance(RESTARTS_MAX, RESTARTS_MS);
				const once = (key: string, what: Effect.Effect<void, never, Sight | Waking>) =>
					FiberMap.run(fibers, key, what, { onlyIfMissing: true });
				// What comes meanwhile waits in the queues.
				yield* reported("the cards of teams", Effect.asVoid(fromRoam((call) => store.uncheckTeams(call))));
				yield* Deferred.into(leftBehind(reach, boot), seenTo);
				yield* Effect.forkScoped(
					Stream.runForEach(Stream.fromQueue(followed), (thread) =>
						reported(
							"following a team",
							Effect.gen(function* () {
								const team = yield* teamOf(store, thread);
								for (const { session } of team === null ? [] : seatsAtWork(team))
									yield* once(`place ${session}`, placeFollowed(reach, thread, session));
							}),
						),
					),
				);
				const turns = yield* Semaphore.make(AT_ONCE);
				const again = (thread: Thread, session: SessionId) =>
					once(
						`start ${session}`,
						turns.withPermit(reported("starting a seat again", goOnWith(thread, session, restarts))),
					);
				for (const thread of yield* fromRoam((call) => store.goingTeams({}, call))) {
					Queue.offerUnsafe(followed, thread);
					// Only now that every team is compared: one worker that takes long keeps nobody waiting.
					const team = yield* teamOf(store, thread);
					for (const { session } of team === null ? [] : seatsAtWork(team)) yield* again(thread, session);
				}
				yield* Effect.forkScoped(
					Stream.runForEach(Stream.fromQueue(gone), ({ session, worker }) =>
						reported(
							"the end of a worker",
							Effect.gen(function* () {
								const now = runtime.value.currentWorker(session);
								const [seat] = (yield* fromRoam((call) => store.seatOf.of.page({ session }, 1, call))).items;
								if (seat === undefined || (now !== undefined && now !== worker)) return;
								if ((yield* (yield* Waking).act(seat, "workerGone", [session, worker])) === true)
									yield* again(seat, session);
							}),
						),
					),
				);
				yield* Stream.runForEach(valuesOf(ready), ({ rows }) =>
					Effect.forEach(
						rows,
						(wake) =>
							once(
								`wake ${wake.channel} ${wake.root} ${wake.goal} ${wake.work} ${wake.attempt}`,
								turns.withPermit(delivered(wake)),
							),
						{ discard: true },
					),
				);
			});
			return runRoam(
				Effect.scoped(all).pipe(
					Effect.provideService(Waking, wakingOf(reach, boot, runtime.value.currentWorker)),
					Effect.provideService(Sight, sight(reach.host, things)),
				),
				ctx,
			);
		});
		return {
			boot: (_args, ctx) => runRoam(Effect.as(Deferred.await(seenTo), boot), ctx),
			follow: async (thread) => {
				Queue.offerUnsafe(followed, thread);
				return null;
			},
			gone: async (its) => {
				Queue.offerUnsafe(gone, its);
				return null;
			},
		};
	});
	// Nobody needs to ask for it: it is there from the start.
	contribute(host, channelsPlugin.id("teams"), (self) => {
		self.get(TeamKeeper, {});
	});
}

const teamOf = (store: Reach["store"], thread: Thread) =>
	fromRoam((call) => store.team({ channel: thread.channel, root: thread.root }, call) as Promise<Team | null>);

/** Everything the server before this one left: seats half made, sessions gone meanwhile, rights lost, work under way. */
const leftBehind = Effect.fnUntraced(function* (reach: Reach, boot: string) {
	yield* Effect.forEach(
		yield* fromRoam((call) => reach.store.goingTeams({}, call)),
		(thread) =>
			reported(
				"what the last server left of a team",
				leftOf(reach, thread, boot).pipe(
					Effect.tapError(() =>
						Effect.ignore(
							fromRoam((call) => actOnTeam(reach.store, thread, "attend", ["not-rechecked", ""], call)),
						),
					),
				),
			),
		{ concurrency: COMPARED, discard: true },
	);
});

const leftOf = Effect.fnUntraced(function* ({ store, row, things }: Reach, thread: Thread, boot: string) {
	const before = yield* teamOf(store, thread);
	const sessions = (before?.seats ?? []).flatMap(({ session, retired }) =>
		retired || session === "" ? [] : [session],
	);
	const there = yield* fromRoam((call) => things.archivedOf({ workspaces: sessions }, call));
	for (const session of sessions) {
		if (there.some(({ workspace }) => workspace === session)) continue;
		for (const channel of yield* fromRoam((call) => store.forget({ session }, call)))
			yield* fromRoam((call) => row.publish({ channel }, call));
	}
	const team = yield* teamOf(store, thread);
	if (team === null) return;
	const sees = yield* Sight;
	const mains: Record<SessionId, string | null> = {};
	for (const { session } of seatsAtWork(team)) mains[session] = yield* sees.main(session);
	const away = yield* awayFrom(team);
	// Before it is on its way there is nothing to give, and whoever goes on with it is asked then.
	const lost = team.team.wokenAt === 0 ? [] : yield* lostFor(team, null, away);
	yield* fromRoam((call) => actOnTeam(store, thread, "reconciled", [mains, { boot, lost, away }], call));
});

/** Follows where a seat's session is, by Pi's own word of it, and holds the seat for a person once it is elsewhere. */
const placeFollowed = ({ host, store }: Reach, thread: Thread, session: SessionId) =>
	reported(
		`following ${session}`,
		fromRoamHeld(host, (root) =>
			Effect.gen(function* () {
				const place = yield* fromRoam(() => root.get(Workspace, { workspace: session }));
				const parent = Stream.map(valuesOf(place.info), (info) => String(info.parent));
				const state = Stream.map(valuesOf(place.state), ({ kind }) => kind);
				yield* Stream.merge(parent, state).pipe(
					Stream.changes,
					Stream.mapEffect(() => teamOf(store, thread)),
					Stream.takeWhile((team) => team !== null && team.team.outcome === "none"),
					Stream.runForEach((team) =>
						Effect.gen(function* () {
							const away = yield* awayFrom(team!);
							if (away.length > 0) yield* fromRoam((call) => actOnTeam(store, thread, "awaySeen", [away], call));
						}),
					),
				);
			}),
		),
	);

type Root = Parameters<Parameters<Reach["host"]["root"]>[0]>[0];
/** Runs `what` with what it holds of the server's let go in the end. */
const fromRoamHeld = <A>(host: Reach["host"], what: (root: Root) => Effect.Effect<A, RoamError, Sight>) =>
	Effect.flatMap(Sight, (sees) =>
		fromRoam((call) => host.root((root) => runRoam(Effect.provideService(what(root), Sight, sees), root), call)),
	);

/** `Waking` by the store and Pi's own objects. */
function wakingOf(
	{ host, store, things }: Reach,
	boot: string,
	currentWorker: (session: SessionId) => string | undefined,
): Waking["Service"] {
	const control = <A>(session: SessionId, call: (held: Reference<typeof SessionControl>, ctx: Root) => Promise<A>) =>
		fromRoam((ctx) => host.root(async (root) => call(await root.get(SessionControl, { session }), root), ctx));
	const sees = sight(host, things);
	const isOn = (session: SessionId, readyOn: string | undefined) => {
		const now = currentWorker(session);
		return now !== undefined && readyOn === now;
	};
	return Waking.of({
		boot,
		team: (thread) => teamOf(store, thread),
		act: ({ channel, root }, act, args) => fromRoam((call) => actOnTeam(store, { channel, root }, act, args, call)),
		look: Effect.fnUntraced(
			function* (team, session) {
				const away = yield* awayFrom(team);
				return { away, lost: yield* lostFor(team, session, away) };
			},
			Effect.provideService(Sight, sees),
		),
		// Reading its answers starts its worker, and no turn.
		start: (session) => Effect.asVoid(control(session, (held, ctx) => held.answer({}, ctx))),
		hasTools: (session) =>
			Effect.map(
				fromRoam((call) => store.seatOf.of.page({ session }, 1, call)),
				({ items }) => isOn(session, items[0]?.readyOn),
			),
		tools: (session) =>
			fromRoam((call) =>
				host.root(async (root) => {
					const { seat } = await root.get(SeatDesk, { session });
					await runRoam(
						valuesOf(seat).pipe(
							// Or something changed: it was the end of a worker that had nothing to do and was just stopping.
							Stream.takeUntil((now, at) => isOn(session, now?.readyOn) || at > 0),
							Stream.runDrain,
						),
						root,
					);
				}, call),
			),
		send: (session, conversation, { channel, root, goal, work, attempt }, remindedAt) =>
			control(session, (held, ctx) =>
				held.send(
					{
						// The seat's own, whatever its main one is by then.
						conversation: conversation as never,
						text: remindedAt !== 0 ? REMINDER_TEXT : WAKE_TEXT,
						author: { kind: "plugin", plugin: channelsPlugin.name as PluginName, name: "Team" },
						entry: { kind: WakeEntry.kind, data: { goal, work, attempt } },
						requestId: `team ${channel} ${root} ${goal} ${work} ${attempt}${remindedAt === 0 ? "" : ` again ${remindedAt}`}`,
						whenBusy: "followUp",
					},
					ctx,
				),
			).pipe(Effect.asVoid),
	});
}
