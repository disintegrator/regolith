import { type Ctx, defineFacet, type PiRoamPrincipal, type Watchable } from "@earendil-works/pi-roam/v1";
import { serveMarks, serveSelections, ServerRuntime, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import * as Effect from "effect/Effect";
import { runRoam } from "../../shared/roam.ts";
import { channelLog } from "./channel-log.ts";
import { ChannelRow, serveChannelRow } from "./channel-row.ts";
import { type Author, ChannelKind, ChannelsBelow, PAGE, ReadUpTo, type Settings } from "./contract.ts";
import { serveSessionFacts } from "./facts.ts";
import { serveHandles } from "./handles.ts";
import { serveKeeper } from "./keeper.ts";
import { kickoff } from "./kickoff.ts";
import { loadMore, serveThread } from "./lists.ts";
import { serveMailroom } from "./mailroom.ts";
import { ChannelLog, say } from "./posting.ts";
import { serveSettings, SettingsOf } from "./settings.ts";
import { Kickoff, tryAgain } from "./starting.ts";
import { ChannelStore, serveStore } from "./store.ts";

export default defineFacet((host) => {
	serveStore(host);
	serveChannelRow(host);
	serveThread(host);
	serveHandles(host);
	serveSettings(host);
	serveKeeper(host);
	serveMailroom(host);
	serveSessionFacts(host);
	serveMarks(host, [ReadUpTo]);
	serveSelections(host, [ChannelsBelow]);
	thingServer(host, ChannelKind, {
		values: [SettingsOf],
		implement: ({ thing: channel, workspace, self }) => {
			const store = self.get(ChannelStore, {});
			const row = self.get(ChannelRow, {});
			const top = self.list("messages", [[store.top.of, { channel }]], { first: PAGE });
			const runs = self.list("runs", [[store.runs.of, { channel }]], { first: PAGE });
			// Only `configure` writes them, checked by the contract.
			const settings = SettingsOf.at(self, channel);
			const shown = settings.value as Watchable<Settings>;
			const things = self.get(Things, {});
			const runtime = self.registry(ServerRuntime);
			const kickoffFor = (ctx: Ctx<PiRoamPrincipal>) =>
				kickoff({ workspace, channel, host: runtime.value.host, things, store, settings: () => shown.value }, ctx);
			return {
				messages: () => top.value,
				runs: () => runs.value,
				settings: () => shown,
				more: ({ to }, ctx) => loadMore(top, to, ctx, runs),
				configure: ({ answers, cap }, ctx) =>
					settings.update((now) => ({ answers: answers ?? now.answers, cap: cap ?? now.cap }), ctx),
				tryAgain: ({ root }, ctx) =>
					runRoam(
						tryAgain(root, authorOf(ctx.principal)).pipe(
							Effect.as(null),
							Effect.provideService(Kickoff, kickoffFor(ctx)),
						),
						ctx,
					),
				post: (post, ctx) =>
					runRoam(
						say(authorOf(ctx.principal), post).pipe(
							Effect.provideService(Kickoff, kickoffFor(ctx)),
							Effect.provideServiceEffect(ChannelLog, channelLog({ workspace, channel, store, row }, ctx)),
						),
						ctx,
					),
			};
		},
		deleted: async (channel, ctx) => {
			await (await ctx.get(ChannelStore, {})).clear({ channel }, ctx);
		},
	});
});

/** Who a call's message is by: its own link says it, never the message. */
function authorOf(principal: PiRoamPrincipal | undefined): Author {
	switch (principal?.kind) {
		case "person":
			return { kind: "person", person: principal.person, name: principal.name };
		case "worker":
			// Its handle's name is known once a session is a run's.
			return { kind: "agent", session: principal.session, handle: "" };
		default:
			return { kind: "plugin" };
	}
}
