// The server's way of putting channel messages in front of agents: whatever waits in the outbox is delivered, also what
// a server before this one left there.
import {
	contribute,
	type CallerKey,
	callerKeyOf,
	type FacetHost,
	type Host,
	type PersonId,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	BACKGROUND_CONTEXT,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";
import { fromRoam, runRoam } from "../../shared/roam.ts";
import { valuesOf } from "../../shared/watching.ts";
import { wordsOf } from "./agent-text.ts";
import { type ChannelId, MessageEntry } from "./contract.ts";
import { deliver, type Letter, Mail } from "./delivering.ts";
import { Keeper } from "./keeper.ts";
import { channelsPlugin } from "./plugin.ts";
import { ChannelStore } from "./store.ts";

/** How many messages are delivered at a time. */
const AT_ONCE = 20;

type Reach = {
	readonly host: Host<PiRoamPrincipal>;
	readonly store: Reference<typeof ChannelStore>;
	readonly things: Reference<typeof Things>;
	readonly keeper: Reference<typeof Keeper>;
};

export function serveMailroom(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, channelsPlugin.id("mailroom"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const store = self.get(ChannelStore, {});
		const things = self.get(Things, {});
		const keeper = self.get(Keeper, {});
		const waiting = self.liveQuery(store.waiting.all, {}, { first: AT_ONCE });
		self.onLive((ctx) => {
			const reach = { host: runtime.value.host, store, things, keeper };
			const all = Effect.gen(function* () {
				const fibers = yield* FiberMap.make<string>();
				yield* Stream.runForEach(valuesOf(waiting), ({ rows }) =>
					Effect.forEach(
						rows,
						({ channel, n }) =>
							FiberMap.run(fibers, `${channel}:${n}`, handled(reach, channel, n), { onlyIfMissing: true }),
						{ discard: true },
					),
				);
			});
			return runRoam(Effect.scoped(all), ctx);
		});
	});
}

/** Delivers message `n`, if it still waits. A failure to say what became of it is reported: the next start tries again. */
const handled = (reach: Reach, channel: ChannelId, n: number) =>
	Effect.gen(function* () {
		const { store, things } = reach;
		const waits = yield* fromRoam((ctx) => store.letter({ channel, n }, ctx));
		if (waits === null) return;
		const { parts, before, ...rest } = waits;
		const letter: Letter = {
			...rest,
			channel,
			channelName: (yield* fromRoam((ctx) => things.nameOf({ thing: channel }, ctx))) ?? "",
			n,
			words: wordsOf(parts),
			before: before.map((said) => ({
				n: said.n,
				name: said.author.kind === "person" ? said.author.name : "",
				words: wordsOf(said.parts),
				person: said.author.kind === "person" ? said.author.person : null,
			})),
		};
		yield* Effect.provideService(deliver(letter), Mail, mail(reach));
	}).pipe(
		Effect.catch(({ cause }) =>
			Effect.sync(() => reportError(`channels: delivering message ${n} of ${channel}`, cause, BACKGROUND_CONTEXT)),
		),
	);

/** What delivering needs of the server. */
export function mail({ host, store, things, keeper }: Reach): Mail["Service"] {
	/** `person`'s answer on `session`'s agent, held while `run` uses it. */
	const access = <A>(
		session: SessionId,
		person: PersonId,
		run: (answer: Reference<typeof SessionAccess>["answer"], ctx: Parameters<typeof until>[2]) => Promise<A>,
	) =>
		fromRoam((call) =>
			host.root(async (root) => {
				const callerKey: CallerKey = callerKeyOf({ kind: "person", person });
				return run((await root.get(SessionAccess, { session, callerKey })).answer, root);
			}, call),
		);
	return Mail.of({
		maySend: (session, person) =>
			access(session, person, async (answer, ctx) => sends(await until(answer, (now) => now !== undefined, ctx))),
		lost: (session, person) =>
			Effect.asVoid(
				access(session, person, (answer, ctx) => until(answer, (now) => now !== undefined && !sends(now), ctx)),
			),
		isArchived: (session) =>
			fromRoam((ctx) => things.archivedOf({ workspaces: [session] }, ctx)).pipe(
				Effect.map(([found]) => found?.archived !== false),
			),
		send: ({ session, author, whenBusy, words }, text, spot) =>
			Effect.asVoid(
				fromRoam((call) =>
					host.root(
						async (root) =>
							(await root.get(SessionControl, { session })).send(
								{
									text,
									author: { kind: "person", ...author },
									entry: { kind: MessageEntry.kind, data: { ...spot, text: words } },
									requestId: `${spot.channel}:${spot.n}`,
									whenBusy,
								},
								root,
							),
						call,
					),
				),
			),
		delivered: ({ channel, root, n, session }) =>
			fromRoam((ctx) => store.delivered({ channel, root, n }, ctx)).pipe(
				Effect.andThen(fromRoam((ctx) => keeper.follow({ session }, ctx))),
				Effect.asVoid,
			),
		notDelivered: ({ channel, root, n }, reason) =>
			Effect.asVoid(fromRoam((ctx) => store.notDelivered({ channel, root, n, reason }, ctx))),
	});
}

const sends = (answer: { readonly ticks: readonly string[] } | null | undefined) =>
	answer?.ticks.includes("send") === true;
