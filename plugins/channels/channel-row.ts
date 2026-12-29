// What a channel's row says in every list, published from what is stored. One publication at a time, each reading the
// store at its turn: so the last one says what is newest, whichever post was first to ask. At the host's start each
// channel's row is compared with the store, for a post whose publication a crash took.
import {
	BACKGROUND_CONTEXT,
	type EpochMs,
	type FacetHost,
	method,
	obj,
	type PiRoamPrincipal,
	type Reference,
	reportError,
} from "@earendil-works/pi-roam/v1";
import { setRowFacts, Things } from "@earendil-works/pi-roam/v1/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { fromRoam, type RoamError, runRoam } from "../../shared/roam.ts";
import { ChannelId, ChannelKind, type ChannelSummary } from "./contract.ts";
import { channelsPlugin } from "./plugin.ts";
import { ChannelStore } from "./store.ts";

/** The newest message that counts as unread, 0 for none, and its time. */
type Newest = { readonly n: number; readonly at: EpochMs };

/** What is stored of the channels, and what their rows say. */
export class ChannelRows extends Context.Service<
	ChannelRows,
	{
		/** The channels anything was said in. */
		readonly spoken: Effect.Effect<readonly ChannelId[], RoamError>;
		newest(channel: ChannelId): Effect.Effect<Newest, RoamError>;
		/** What a row says now, null before it said anything; undefined: there is no row, the channel is archived or gone. */
		said(channel: ChannelId): Effect.Effect<ChannelSummary | null | undefined, RoamError>;
		say(channel: ChannelId, summary: ChannelSummary, touchedAt: EpochMs): Effect.Effect<void, RoamError>;
	}
>()("regolith.channels/ChannelRows") {}

/** Makes `channel`'s row say what is stored, if it says something else. */
const publishRow = Effect.fnUntraced(function* (channel: ChannelId) {
	const rows = yield* ChannelRows;
	const { n, at } = yield* rows.newest(channel);
	const said = yield* rows.said(channel);
	if (said === undefined || (said?.newest ?? 0) === n) return;
	yield* rows.say(channel, { newest: n, needsYou: said?.needsYou ?? 0 }, at);
});

/** `publishRow`, one at a time. */
export function inTurn() {
	const turn = Semaphore.makeUnsafe(1);
	return (channel: ChannelId) => turn.withPermit(publishRow(channel));
}

/** Publishes every channel anything was said in. One that fails is reported, and keeps no other from its turn. */
export const publishAll = Effect.fnUntraced(function* (publish: ReturnType<typeof inTurn>) {
	const { spoken } = yield* ChannelRows;
	for (const channel of yield* spoken)
		yield* publish(channel).pipe(
			Effect.catch(({ cause }) =>
				Effect.sync(() => reportError(`channels: the row of ${channel}`, cause, BACKGROUND_CONTEXT)),
			),
		);
});

export const ChannelRow = channelsPlugin.local("row", {
	version: 1,
	params: {},
	members: { publish: method(obj({ channel: ChannelId })) },
});

export function serveChannelRow(host: FacetHost<PiRoamPrincipal>): void {
	// With no params it lives as long as the host, held or not.
	host.serve(ChannelRow, (_params, self) => {
		const rows = channelRows(self.get(ChannelStore, {}), self.get(Things, {}));
		const publish = inTurn();
		self.onLive((ctx) => runRoam(publishAll(publish).pipe(Effect.provideService(ChannelRows, rows)), ctx));
		return {
			publish: ({ channel }, ctx) =>
				runRoam(publish(channel).pipe(Effect.as(null), Effect.provideService(ChannelRows, rows)), ctx),
		};
	});
}

function channelRows(store: Reference<typeof ChannelStore>, things: Reference<typeof Things>): ChannelRows["Service"] {
	return ChannelRows.of({
		spoken: fromRoam((ctx) => store.spoken({}, ctx)),
		newest: (channel) => fromRoam((ctx) => store.newest({ channel }, ctx)),
		said: (channel) =>
			fromRoam((ctx) => things.factsOf({ rows: [channel] }, ctx)).pipe(
				// Only this plugin sets the facts of its kind, checked by the kind's summary.
				Effect.map(([row]) => row && (row.summary as ChannelSummary | null)),
			),
		say: (channel, summary, touchedAt) =>
			fromRoam((ctx) => setRowFacts(things, ChannelKind, { row: channel, touchedAt, summary }, ctx)),
	});
}
