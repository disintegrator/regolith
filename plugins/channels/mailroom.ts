// The server's way of putting channel messages in front of agents: whatever waits in the outbox is delivered, also what
// a server before this one left there.
import {
	contribute,
	type FacetHost,
	type Host,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	BACKGROUND_CONTEXT,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { fromRoam, runRoam } from "../../shared/roam.ts";
import { valuesOf } from "../../shared/watching.ts";
import { maySend } from "./access.ts";
import { wordsOf } from "./agent-text.ts";
import { placed } from "./answers.ts";
import { ChannelRow } from "./channel-row.ts";
import { MessageEntry } from "./contract.ts";
import { deliver, type Letter, Mail } from "./delivering.ts";
import { Keeper } from "./keeper.ts";
import { channelsPlugin } from "./plugin.ts";
import { reported } from "./reported.ts";
import { formIn, livesInGlobal } from "./settings.ts";
import { ChannelStore } from "./store.ts";
import { heard } from "./transcript.ts";

/** How many messages are delivered at a time. */
const AT_ONCE = 20;

type Reach = {
	readonly host: Host<PiRoamPrincipal>;
	readonly store: Reference<typeof ChannelStore>;
	readonly things: Reference<typeof Things>;
	readonly keeper: Reference<typeof Keeper>;
	readonly row: Reference<typeof ChannelRow>;
};

export function serveMailroom(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, channelsPlugin.id("mailroom"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const store = self.get(ChannelStore, {});
		const things = self.get(Things, {});
		const keeper = self.get(Keeper, {});
		const row = self.get(ChannelRow, {});
		const waiting = self.liveQuery(store.waiting.all, {}, { first: AT_ONCE });
		self.onLive((ctx) => {
			const reach = { host: runtime.value.host, store, things, keeper, row };
			const all = Effect.gen(function* () {
				const fibers = yield* FiberMap.make<string>();
				const inTurn = turns();
				yield* Stream.runForEach(valuesOf(waiting), ({ rows }) =>
					Effect.forEach(
						rows,
						({ channel, n, session }) =>
							// Each takes the first that waits at its turn, so all of them go, in the order of their numbers.
							FiberMap.run(fibers, `${channel}:${n}`, inTurn(session, handled(reach, session)), {
								onlyIfMissing: true,
							}),
						{ discard: true },
					),
				);
			});
			return runRoam(Effect.scoped(all), ctx);
		});
	});
}

/** One thing at a time for each session, whoever came first first. */
function turns() {
	const all = new Map<SessionId, Semaphore.Semaphore>();
	return <A, E, R>(session: SessionId, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
		const turn = all.get(session) ?? Semaphore.makeUnsafe(1);
		all.set(session, turn);
		return turn.withPermit(effect);
	};
}

/**
 * Delivers the first message that waits for `session`, if one still does. A failure to say what became of it is
 * reported: the next start tries again.
 */
const handled = (reach: Reach, session: SessionId) =>
	Effect.gen(function* () {
		const { store, things } = reach;
		const waits = yield* fromRoam((ctx) => store.letter({ session }, ctx));
		if (waits === null) return;
		const { parts, before, ...rest } = waits;
		const { channel } = rest;
		const letter: Letter = {
			...rest,
			channelName: (yield* fromRoam((ctx) => things.nameOf({ thing: channel }, ctx))) ?? "",
			form: yield* fromRoam((ctx) => reach.host.root((root) => runRoam(formIn(root, things, channel), root), ctx)),
			isGlobal: yield* livesInGlobal(things, channel),
			words: wordsOf(parts),
			before: before.map((said) => ({
				n: said.n,
				name: said.author.kind === "person" ? said.author.name : "",
				words: wordsOf(said.parts),
				pressed: said.pressed,
				person: said.author.kind === "person" ? said.author.person : null,
			})),
		};
		yield* Effect.provideService(deliver(letter), Mail, mail(reach));
	}).pipe(
		Effect.catch(({ cause }) =>
			Effect.sync(() => reportError(`channels: delivering a message to ${session}`, cause, BACKGROUND_CONTEXT)),
		),
	);

/** What delivering needs of the server. */
export function mail({ host, store, things, keeper, row }: Reach): Mail["Service"] {
	return Mail.of({
		maySend: (session, person) => maySend(host, session, person),
		lost: (session, person) => Effect.asVoid(maySend(host, session, person, false)),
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
		isPlaced: ({ session, channel, n }) =>
			fromRoam((call) =>
				host.root(async (root) => {
					const run = await store.runOf({ session }, root);
					if (run === null) return false;
					return placed(await runRoam(heard(root, session, run), root), { channel, n });
				}, call),
			),
		delivered: ({ channel, root, n, session }) =>
			fromRoam((ctx) => store.delivered({ channel, root, n }, ctx)).pipe(
				Effect.andThen(fromRoam((ctx) => keeper.follow({ session }, ctx))),
				Effect.asVoid,
			),
		notDelivered: Effect.fnUntraced(function* ({ channel, root, n, session }, reason) {
			yield* fromRoam((ctx) => store.notDelivered({ channel, root, n, reason }, ctx));
			// A follow-up had the run at work and nobody following it; and the thread may have a line more.
			yield* fromRoam((ctx) => keeper.follow({ session }, ctx));
			yield* reported(
				"the channel's row after a message that didn't arrive",
				Effect.asVoid(fromRoam((ctx) => row.publish({ channel }, ctx))),
			);
		}),
	});
}
