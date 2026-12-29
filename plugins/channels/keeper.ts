// The server's keeper of runs: follows the session of every run at work, and again whenever a session's worker tells
// something. At the server's start it takes up what the one before it left.
import {
	contribute,
	epochNow,
	type FacetHost,
	type Host,
	isChordError,
	method,
	obj,
	type PiRoamPrincipal,
	type Reference,
	type RequestId,
	reportError,
	SessionId,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { RequestOutcomeOf, ServerRuntime, Things, WorkerRunners } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { AgentConversation, type SessionSummary } from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { fromRoam, RoamContext, type RoamError, runRoam } from "../../shared/roam.ts";
import { valuesOf } from "../../shared/watching.ts";
import { counts, isMessage } from "./answers.ts";
import { ChannelRow } from "./channel-row.ts";
import { follow, Followed, type Sight, type Worker } from "./following.ts";
import { SessionFacts } from "./own.ts";
import { channelsPlugin } from "./plugin.ts";
import { formIn } from "./settings.ts";
import { ChannelStore } from "./store.ts";
import { told } from "./telling.ts";

type PlaceHeld = Reference<typeof Workspace>;
type FactsHeld = Reference<typeof SessionFacts>["facts"];
type Root = Parameters<Parameters<Host<PiRoamPrincipal>["root"]>[0]>[0];

export const Keeper = channelsPlugin.local("keeper", {
	version: 1,
	params: {},
	members: {
		/** Follows `session` from now on, anew if it is followed already. */
		follow: method(obj({ session: SessionId })),
	},
});

/** What following needs of the server. */
type Reach = {
	readonly host: Host<PiRoamPrincipal>;
	readonly store: Reference<typeof ChannelStore>;
	readonly row: Reference<typeof ChannelRow>;
	readonly things: Reference<typeof Things>;
	readonly workerOf: (session: SessionId) => Worker;
};

export function serveKeeper(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Keeper, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		const runners = self.registry(WorkerRunners);
		const store = self.get(ChannelStore, {});
		const row = self.get(ChannelRow, {});
		const things = self.get(Things, {});
		const born = epochNow();
		const asked = Effect.runSync(Queue.unbounded<SessionId>());
		const reach = (): Reach => ({
			host: runtime.value.host,
			store,
			row,
			things,
			workerOf: (session) => {
				const status = runners.value?.state()[session]?.status;
				return status === undefined ? "none" : status === "failed" ? "failed" : "alive";
			},
		});
		self.onLive((ctx) => runRoam(Effect.scoped(keep(reach(), born, asked)), ctx));
		return {
			follow: async ({ session }) => {
				Queue.offerUnsafe(asked, session);
				return null;
			},
		};
	});
	contribute(host, channelsPlugin.id("removed-sessions"), (self) => {
		const store = self.get(ChannelStore, {});
		const row = self.get(ChannelRow, {});
		self.contribute(SessionRemoved, async (session, ctx) => {
			for (const channel of await store.forget({ session }, ctx)) await row.publish({ channel }, ctx);
		});
	});
}

const keep = Effect.fnUntraced(function* (
	reach: Reach,
	born: ReturnType<typeof epochNow>,
	asked: Queue.Queue<SessionId>,
) {
	const fibers = yield* FiberMap.make<SessionId>();
	const start = (session: SessionId, lookNow: boolean) =>
		FiberMap.run(fibers, session, followed(reach, session, lookNow));
	// Begun by a call that ended with the server before this one.
	yield* fromRoam((ctx) => reach.store.interrupted({ before: born }, ctx));
	for (const session of yield* fromRoam((ctx) => reach.store.atWork({}, ctx))) yield* start(session, true);
	return yield* Effect.forever(Effect.flatMap(Queue.take(asked), (session) => start(session, false)));
});

/** Follows `session` as the server, everything it holds of it let go in the end. A failure is reported. */
const followed = (reach: Reach, session: SessionId, lookNow: boolean) =>
	Effect.gen(function* () {
		const outer = yield* RoamContext;
		yield* fromRoam((ctx) =>
			reach.host.root(
				(root) =>
					runRoam(Effect.provideServiceEffect(follow(lookNow), Followed, sessionSeen(reach, session, root)), root),
				ctx,
			),
		).pipe(
			Effect.catch(({ cause }) => Effect.sync(() => reportError(`channels: following ${session}`, cause, outer))),
		);
	});

/** `session` as the server sees it, in the scope of `root`. */
const sessionSeen = Effect.fnUntraced(function* (
	{ store, row, things, workerOf }: Reach,
	session: SessionId,
	root: Root,
) {
	/** Nobody can hold it: it is archived, or was removed while the plugin was off. */
	const absent = Effect.gen(function* () {
		const known = yield* fromRoam((ctx) => things.archivedOf({ workspaces: [session] }, ctx));
		if (known.length === 0) yield* fromRoam((ctx) => store.forget({ session }, ctx));
		return { kind: "archived" } satisfies Sight;
	});
	const held = yield* fromRoam(async () => ({
		place: await root.get(Workspace, { workspace: session }),
		facts: (await root.get(SessionFacts, { session })).facts,
	})).pipe(
		Effect.catchIf(
			({ cause }) => isChordError(cause, "forbidden"),
			() => Effect.succeed(null),
		),
	);
	const run = fromRoam((ctx) => store.runOf({ session }, ctx));
	const published = Effect.gen(function* () {
		const now = yield* run;
		if (now !== null) yield* fromRoam((ctx) => row.publish({ channel: now.channel }, ctx));
	});

	const seen = (place: PlaceHeld, facts: FactsHeld): Stream.Stream<Sight, RoamError> => {
		const summary = Stream.map(
			valuesOf(place.activity!),
			// Only the sessions plugin writes a session's, by its kind's schema.
			(activity) => activity.summary as SessionSummary | null,
		);
		const known = Stream.zipLatest(summary, valuesOf(facts)).pipe(
			Stream.flatMap(([now, facts]) =>
				// Its worker may still tell something as it ends.
				now === null || place.state.value.kind === "failed"
					? Stream.empty
					: Stream.succeed<Sight>({ kind: "known", known: { summary: now, facts } }),
			),
		);
		const lost = valuesOf(place.state).pipe(
			Stream.filter((state) => state.kind === "failed"),
			Stream.mapEffect(() => absent),
		);
		return Stream.merge(known, lost);
	};

	/** The main conversation's entries before entry `before` (0: the newest), at most 100, oldest first. */
	const page = (before: number, limit: number) =>
		fromRoam(async (ctx) => {
			const place = await root.get(Workspace, { workspace: session });
			const { summary: now } = await until(place.activity!, ({ summary }) => summary !== null, ctx);
			const { main } = now as SessionSummary;
			const conversation = await root.get(AgentConversation, { session, conversation: main });
			const bound = before === 0 ? {} : { maxEntry: (before - 1) as EntryRecord["id"] };
			const found = await withTicks(conversation, "read")!.entries({ order: "descending", limit, ...bound }, ctx);
			// Durable's own entries, sent without a schema.
			return { items: found.items as EntryRecord[], more: found.more };
		});

	return Followed.of({
		run,
		sights: held === null ? Stream.fromEffect(absent) : seen(held.place, held.facts),
		open: (requests) =>
			Stream.unwrap(
				Effect.gen(function* () {
					const outcomes = yield* fromRoam(() =>
						Promise.all(
							requests.map(async (request) => {
								// The worker told an id Pi Roam gave it.
								const held = await root.get(RequestOutcomeOf, { request: request as RequestId });
								return held.outcome;
							}),
						),
					);
					return Stream.mergeAll(outcomes.map(valuesOf), { concurrency: "unbounded" }).pipe(
						Stream.map(() => outcomes.filter(({ value }) => value.kind === "open").length),
						Stream.changes,
					);
				}),
			),
		heard: Effect.fnUntraced(function* ({ channel, settledUpTo }) {
			const heard: EntryRecord[] = [];
			for (let before = 0; ;) {
				const { items, more } = yield* page(before, 100);
				const from =
					settledUpTo < 0
						? items.findIndex((entry) => isMessage(entry, { channel, n: -settledUpTo }))
						: items.findIndex(({ id }) => id > settledUpTo);
				const oldest = items[0]?.id ?? 0;
				if (from >= 0) heard.unshift(...items.slice(from).filter(counts));
				else if (settledUpTo < 0) heard.unshift(...items.filter(counts));
				if (settledUpTo < 0 ? from >= 0 : from !== 0) return heard;
				// The message to begin with isn't there yet.
				if (!more) return settledUpTo < 0 ? [] : heard;
				before = oldest;
			}
		}),
		started: ({ channel, root: thread, startedWith }) =>
			Effect.asVoid(fromRoam((ctx) => store.delivered({ channel, root: thread, n: startedWith }, ctx))),
		stand: Effect.fnUntraced(function* (standing, reason, upTo) {
			const written = yield* fromRoam((ctx) => store.stand({ session, standing, reason, told: upTo }, ctx));
			if (written) yield* published;
			return written;
		}),
		conclude: Effect.fnUntraced(function* (now, { tell, ...end }) {
			const form = yield* formIn(root, things, now.channel);
			const posts = tell.map((telling) => ({
				entry: telling.entry,
				post: told(telling, { session, handle: now.handleName, form }),
			}));
			const written = yield* fromRoam((ctx) => store.conclude({ session, ...end, posts }, ctx));
			if (written) yield* published;
			return written;
		}),
		takeAsTold: ({ answeredUpTo, newest }) =>
			Effect.asVoid(fromRoam((ctx) => store.takeAsTold({ session, answeredUpTo, newest }, ctx))),
		shut: fromRoam((ctx) => store.shut({ session }, ctx)).pipe(Effect.andThen(published)),
		worker: Effect.sync(() => workerOf(session)),
		wake: Effect.asVoid(page(0, 1)),
	});
});
