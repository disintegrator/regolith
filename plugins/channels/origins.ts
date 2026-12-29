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

export function serveOrigins(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Readable, ({ workspace, person }, self) => ({
		channels: self.derive([givesTo(self, workspace, { kind: "person", person })], ([given]) =>
			Object.entries(given).flatMap(([thing, { kind, ticks }]) =>
				// A key of `given` is a thing's id, its kind beside it.
				kind === ChannelKind.name && ticks.includes("read") ? [thing as ChannelId] : [],
			),
		),
	}));
	host.serve(
		Origins,
		(_params, principal, _admitted, self) => {
			const store = self.get(ChannelStore, {});
			const things = self.get(Things, {});
			const runtime = self.registry(ServerRuntime);
			const started = self.liveQuery(store.origins.newest, {}, { first: ORIGINS_MAX });
			const list = self.writable<readonly Origin[]>([]);
			self.onLive((ctx) =>
				principal.kind !== "person"
					? Promise.resolve()
					: runRoam(
							follow(
								Stream.map(valuesOf(started), ({ rows }) => rows),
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

/** Which workspaces lie in `place`, now and as one comes or goes: what else changes about them is passed over. */
const children = (host: Pick<Host<PiRoamPrincipal>, "root">, place: WorkspaceId) =>
	Stream.callback<string, RoamError>((queue) =>
		fromRoam((call) =>
			host.root(async (root) => {
				const { children: listed } = await root.get(Workspace, { workspace: place });
				const ids = Stream.map(valuesOf(listed!), ({ rows }) =>
					rows
						.map(({ workspace }) => workspace)
						.toSorted()
						.join(" "),
				);
				return runRoam(
					Stream.runForEach(Stream.changes(ids), (now) => Queue.offer(queue, now)),
					root,
				);
			}, call),
		),
	);

/** What following needs of the server. */
export type Reach = {
	/** The place a session lies in; null: it is archived or gone. */
	placeOf(session: SessionId): Effect.Effect<WorkspaceId | null, RoamError>;
	/** Whether the reader may read the channel from its session now. */
	mayRead(origin: Origin): Effect.Effect<boolean, RoamError>;
	/** The channels the reader may read at a place, or from a session, now and as that changes. */
	readable(workspace: WorkspaceId): Stream.Stream<readonly ChannelId[], RoamError>;
	/** Says something now, and each time a session comes to a place or leaves it. */
	children(place: WorkspaceId): Stream.Stream<unknown, RoamError>;
};

type Told = { readonly workspace: WorkspaceId; readonly channels: readonly ChannelId[] };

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
			const news = yield* Queue.unbounded<readonly Origin[] | Told | "moved">();
			yield* Effect.forkScoped(Stream.runForEach(started, (rows) => Queue.offer(news, rows)));
			/** What each place or session followed gives the reader. */
			const read = new Map<WorkspaceId, ReadonlySet<ChannelId>>();
			/** The sessions, each in its place. */
			let sessions: readonly Origin[] = [];
			let rows: readonly (Origin & { readonly place: WorkspaceId })[] = [];
			/** Those that gave the reader the channel though their place didn't, and those that didn't either. */
			let guests = new Map<SessionId, boolean>();
			const has = (at: WorkspaceId, channel: ChannelId) => read.get(at)?.has(channel);
			for (;;) {
				const next = yield* Queue.take(news);
				if (next !== "moved" && "workspace" in next) {
					// One that isn't followed any more may still have said something.
					if (!(yield* FiberMap.has(fibers, next.workspace))) continue;
					read.set(next.workspace, new Set(next.channels));
				} else {
					if (next !== "moved") sessions = next;
					const placed = yield* Effect.forEach(
						sessions,
						(origin) =>
							Effect.map(reach.placeOf(origin.session), (place) =>
								place === null ? [] : [{ ...origin, place }],
							),
						LOOKS,
					);
					rows = placed.flat();
				}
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
				const places = new Set<WorkspaceId>(rows.map(({ place }) => place));
				const followed = new Set(places);
				for (const [session, may] of guests) if (may) followed.add(session);
				for (const at of read.keys())
					if (!followed.has(at)) {
						read.delete(at);
						yield* FiberMap.remove(fibers, at);
					}
				for (const workspace of followed)
					yield* FiberMap.run(
						fibers,
						workspace,
						Effect.all(
							[
								Stream.runForEach(reach.readable(workspace), (channels) =>
									Queue.offer(news, { workspace, channels }),
								),
								// Beside what is read: a place that can't say who comes and goes still gives what it gives.
								places.has(workspace)
									? Effect.ignore(
											Stream.runForEach(reach.children(workspace), () => Queue.offer(news, "moved")),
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
