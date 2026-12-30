// What a start of the server finds of teams: seats that were being made as the one before it ended, and sessions removed
// meanwhile. Nothing is handed out here.
import {
	contribute,
	type FacetHost,
	method,
	obj,
	type PiRoamPrincipal,
	type Reference,
	str,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { fromRoam, type RoamError, runRoam } from "../../shared/roam.ts";
import { ChannelRow } from "./channel-row.ts";
import { channelsPlugin } from "./plugin.ts";
import { reported } from "./reported.ts";
import { actOnTeam, ChannelStore } from "./store.ts";
import type { Thread } from "./team-rows.ts";
import type { Team } from "./team-rules.ts";

export const TeamKeeper = channelsPlugin.local("team-keeper", {
	version: 1,
	params: {},
	members: {
		/** This start of the server, by a name of its own; answered once what the last one left is seen to. */
		boot: method(obj({}), str()),
	},
});

type Reach = {
	readonly store: Reference<typeof ChannelStore>;
	readonly row: Reference<typeof ChannelRow>;
	readonly things: Reference<typeof Things>;
};

export function serveTeamKeeper(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(TeamKeeper, (_params, self) => {
		const reach: Reach = {
			store: self.get(ChannelStore, {}),
			row: self.get(ChannelRow, {}),
			things: self.get(Things, {}),
		};
		const boot = uuidv7();
		const seenTo = Deferred.makeUnsafe<void, RoamError>();
		self.onLive((ctx) => runRoam(Effect.asVoid(Deferred.into(leftBehind(reach), seenTo)), ctx));
		return { boot: (_args, ctx) => runRoam(Effect.as(Deferred.await(seenTo), boot), ctx) };
	});
	// Nobody needs to ask for it: it is there from the start.
	contribute(host, channelsPlugin.id("teams"), (self) => {
		self.get(TeamKeeper, {});
	});
}

const leftBehind = Effect.fnUntraced(function* (reach: Reach) {
	for (const thread of yield* fromRoam((call) => reach.store.goingTeams({}, call)))
		yield* reported("what the last server left of a team", leftOf(reach, thread));
});

const leftOf = Effect.fnUntraced(function* ({ store, row, things }: Reach, thread: Thread) {
	const team = (yield* fromRoam((call) => store.team(thread, call))) as Team | null;
	const sessions = (team?.seats ?? []).flatMap(({ session, retired }) => (retired || session === "" ? [] : [session]));
	const there = yield* fromRoam((call) => things.archivedOf({ workspaces: sessions }, call));
	for (const session of sessions) {
		if (there.some(({ workspace }) => workspace === session)) continue;
		for (const channel of yield* fromRoam((call) => store.forget({ session }, call)))
			yield* fromRoam((call) => row.publish({ channel }, call));
	}
	yield* fromRoam((call) => actOnTeam(store, thread, "interrupted", [], call));
});
