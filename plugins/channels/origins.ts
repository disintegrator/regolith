// Which sessions channels started, told to each person for the channels they may read. What a session gives someone
// decides, for a channel is opened from there. To hold that answer for hundreds of sessions and every reader would cost
// too much, so the place a session lies in is asked first: what comes down to it comes down to its sessions. Only where
// that gives nothing are the sessions asked, once, and followed where the reader is a guest of one.
import {
	allow,
	arr,
	callerKeyOf,
	constant,
	deny,
	type FacetHost,
	type Host,
	nullable,
	PersonId,
	type PiRoamPrincipal,
	type SessionId,
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { givesTo, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { fromRoam, type RoamError, runRoam } from "../../shared/roam.ts";
import { valuesOf } from "../../shared/watching.ts";
import { ChannelId, ChannelKind, type Origin, Origins, ORIGINS_MAX } from "./contract.ts";
import { channelsPlugin } from "./plugin.ts";
import { ChannelStore } from "./store.ts";

const SERVER = callerKeyOf({ kind: "server" });

/** The channels `person` may read at `workspace`, live. For the plugin's own server code. */
const Readable = channelsPlugin.local("readable", {
	version: 1,
	params: { workspace: WorkspaceId, person: PersonId },
	members: { channels: arr(ChannelId) },
});

/** Which workspaces lie in `workspace`, live: what else changes about them is passed over, once for every reader. */
const Lying = channelsPlugin.local("lying", {
	version: 1,
	params: { workspace: WorkspaceId },
	/** Null until it is known. */
	members: { here: nullable(arr(WorkspaceId)) },
});

export function serveOrigins(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Readable, ({ workspace, person }, self) => ({
		channels: self.derive([givesTo(self, workspace, { kind: "person", person })], ([given]) =>
			Object.entries(given).flatMap(([thing, { kind, ticks }]) =>
				// A key of `given` is a thing's id, its kind beside it.
				kind === ChannelKind.name && ticks.includes("read") ? [thing as ChannelId] : [],
			),
		),
	}));
	host.serve(Lying, ({ workspace }, self) => {
		const runtime = self.registry(ServerRuntime);
		const here = self.writable<readonly WorkspaceId[] | null>(null);
		self.onLive((ctx) =>
			// By a hold of its own: the server has the list only once it is let in.
			runtime.value.host.root(async (root) => {
				const { children } = await root.get(Workspace, { workspace });
				const now = Stream.map(valuesOf(children!), ({ rows }) => rows.map((row) => row.workspace).toSorted());
				await runRoam(
					Stream.runForEach(now, (ids) => Effect.sync(() => here.set(ids))),
					root,
				);
			}, ctx),
		);
		// Derived, so that only a change of the ids is told.
		return { here: self.derive([here], ([ids]) => ids && [...ids]) };
	});
	host.serve(
		Origins,
		(_params, principal, _admitted, self) => {
			const store = self.get(ChannelStore, {});
			const things = self.get(Things, {});
			const runtime = self.registry(ServerRuntime);
			const ofRuns = self.liveQuery(store.origins.newest, {}, { first: ORIGINS_MAX });
			const ofTeams = self.liveQuery(store.teamOrigins.newest, {}, { first: ORIGINS_MAX });
			const list = self.writable<readonly Origin[]>([]);
			self.onLive((ctx) =>
				principal.kind !== "person"
					? Promise.resolve()
					: runRoam(
							follow(
								Stream.map(Stream.zipLatest(valuesOf(ofRuns), valuesOf(ofTeams)), ([runs, teams]) =>
									newestOf(runs.rows, teams.rows),
								),
								{
									placeOf: (session) =>
										fromRoam((call) =>
											things.answerOf({ workspace: session, thing: session, callerKey: SERVER }, call),
										).pipe(Effect.map((answer) => answer?.above?.[0] ?? null)),
									mayRead: ({ session, channel }) =>
										fromRoam((call) =>
											things.answerOf(
												{ workspace: session, thing: channel, callerKey: callerKeyOf(principal) },
												call,
											),
										).pipe(Effect.map((answer) => answer?.ticks.includes("read") === true)),
									readable: (workspace) => readable(runtime.value.host, workspace, principal.person),
									children: (place) => children(runtime.value.host, place),
								},
								(now) => list.set(now),
							),
							ctx,
						),
			);
			return { list: self.derive([list], ([now]) => [...now]) };
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({}) : deny("channels: a person's page asks this")),
		},
	);
}

/** `Readable`, held for as long as it is watched. */
const readable = (host: Pick<Host<PiRoamPrincipal>, "root">, workspace: WorkspaceId, person: PersonId) =>
	Stream.callback<readonly ChannelId[], RoamError>((queue) =>
		fromRoam((call) =>
			host.root(
				async (root) =>
					runRoam(
						Stream.runForEach(valuesOf((await root.get(Readable, { workspace, person })).channels), (now) =>
							Queue.offer(queue, now),
						),
						root,
					),
				call,
			),
		),
	);

/** `Lying`, held for as long as it is watched. */
const children = (host: Pick<Host<PiRoamPrincipal>, "root">, workspace: WorkspaceId) =>
	Stream.callback<readonly WorkspaceId[], RoamError>((queue) =>
		fromRoam((call) =>
			host.root(
				async (root) =>
					runRoam(
						Stream.runForEach(valuesOf((await root.get(Lying, { workspace })).here), (now) =>
							now === null ? Effect.void : Queue.offer(queue, now),
						),
						root,
					),
				call,
			),
		),
	);

/** The newest sessions of both lists, a session's id saying when it was made. */
const newestOf = (runs: readonly Origin[], teams: readonly Origin[]): readonly Origin[] =>
	teams.length === 0
		? runs
		: [...runs, ...teams].toSorted((a, b) => (a.session < b.session ? 1 : -1)).slice(0, ORIGINS_MAX);

/** What following needs of the server. */
export type Reach = {
	/** The place a session lies in; null: it is archived or gone. */
	placeOf(session: SessionId): Effect.Effect<WorkspaceId | null, RoamError>;
	/** Whether the reader may read the channel from its session now. */
	mayRead(origin: Origin): Effect.Effect<boolean, RoamError>;
	/** The channels the reader may read at a place, or from a session, now and as that changes. */
	readable(workspace: WorkspaceId): Stream.Stream<readonly ChannelId[], RoamError>;
	/** The sessions, and what else lies in a place, now and each time one comes or leaves. */
	children(place: WorkspaceId): Stream.Stream<readonly WorkspaceId[], RoamError>;
};

/** What following is told: the sessions listed, what a place or a session gives the reader, or what lies in a place. */
type News =
	| { readonly kind: "listed"; readonly origins: readonly Origin[] }
	| { readonly kind: "gives"; readonly at: WorkspaceId; readonly channels: readonly ChannelId[] }
	| { readonly kind: "lying"; readonly place: WorkspaceId; readonly here: readonly WorkspaceId[] };

const LOOKS = { concurrency: 20 } as const;

/** Tells `tell` those of the sessions `started` whose channel the reader may read, at the start and at every change. */
export const follow = (
	started: Stream.Stream<readonly Origin[], RoamError>,
	reach: Reach,
	tell: (list: readonly Origin[]) => void,
) =>
	Effect.scoped(
		Effect.gen(function* () {
			const fibers = yield* FiberMap.make<WorkspaceId>();
			const news = yield* Queue.unbounded<News>();
			yield* Effect.forkScoped(
				Stream.runForEach(started, (origins) => Queue.offer(news, { kind: "listed", origins })),
			);
			/** What each place or session followed gives the reader. */
			const read = new Map<WorkspaceId, ReadonlySet<ChannelId>>();
			let listed: readonly Origin[] = [];
			/** Where each session listed lies; null: it is archived or gone. */
			const places = new Map<SessionId, WorkspaceId | null>();
			/** Those that gave the reader the channel though their place didn't, and those that didn't either. */
			let guests = new Map<SessionId, boolean>();
			const has = (at: WorkspaceId, channel: ChannelId) => read.get(at)?.has(channel);
			for (;;) {
				/** The sessions to look for: those of which something says that they lie elsewhere than was seen. */
				const look = new Set<SessionId>();
				let changed = false;
				// All there is: many may come or go at once.
				for (const next of yield* Queue.takeAll(news))
					switch (next.kind) {
						case "listed": {
							listed = next.origins;
							const now = new Set(listed.map(({ session }) => session));
							for (const session of places.keys()) if (!now.has(session)) places.delete(session);
							for (const session of now) if ((places.get(session) ?? null) === null) look.add(session);
							changed = true;
							break;
						}
						case "gives":
							// One that isn't followed any more may still have said something.
							if (!(yield* FiberMap.has(fibers, next.at))) break;
							read.set(next.at, new Set(next.channels));
							changed = true;
							break;
						case "lying": {
							const here = new Set<string>(next.here);
							for (const { session } of listed)
								if ((places.get(session) === next.place) !== here.has(session)) look.add(session);
						}
					}
				if (!changed && look.size === 0) continue;
				yield* Effect.forEach(
					look,
					(session) => Effect.map(reach.placeOf(session), (place) => places.set(session, place)),
					{ ...LOOKS, discard: true },
				);
				const rows = listed.flatMap((origin) => {
					const place = places.get(origin.session) ?? null;
					return place === null ? [] : [{ ...origin, place }];
				});
				// Asked anew at each change, but where a place gives the channel, or hasn't answered yet.
				const outside = rows.filter(({ place, channel }) => has(place, channel) === false);
				const known = guests;
				guests = new Map(
					yield* Effect.forEach(
						outside,
						(origin) =>
							known.get(origin.session) === true
								? Effect.succeed([origin.session, true] as const)
								: Effect.map(reach.mayRead(origin), (may) => [origin.session, may] as const),
						LOOKS,
					),
				);
				const around = new Set<WorkspaceId>(rows.map(({ place }) => place));
				const followed = new Set(around);
				for (const [session, may] of guests) if (may) followed.add(session);
				for (const at of read.keys())
					if (!followed.has(at)) {
						read.delete(at);
						yield* FiberMap.remove(fibers, at);
					}
				for (const at of followed)
					yield* FiberMap.run(
						fibers,
						at,
						Effect.all(
							[
								Stream.runForEach(reach.readable(at), (channels) =>
									Queue.offer(news, { kind: "gives", at, channels }),
								),
								// Beside what is read: a place that can't say who comes and goes still gives what it gives.
								around.has(at)
									? Effect.ignore(
											Stream.runForEach(reach.children(at), (here) =>
												Queue.offer(news, { kind: "lying", place: at, here }),
											),
										)
									: Effect.void,
							],
							{ concurrency: "unbounded", discard: true },
						),
						{ onlyIfMissing: true },
					);
				tell(
					rows
						.filter(
							({ place, session, channel }) => has(place, channel) === true || has(session, channel) === true,
						)
						.map(({ session, channel, root }) => ({ session, channel, root })),
				);
			}
		}),
	);
