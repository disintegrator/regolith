import { defineFacet, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { serveMarks, serveSelections, thingServer } from "@earendil-works/pi-roam/v1/server";
import * as Effect from "effect/Effect";
import { runRoam } from "../../shared/roam.ts";
import { channelLog } from "./channel-log.ts";
import { ChannelRow, serveChannelRow } from "./channel-row.ts";
import { type Author, ChannelKind, ChannelsBelow, PAGE, ReadUpTo } from "./contract.ts";
import { serveHandles } from "./handles.ts";
import { loadMore, serveThread } from "./lists.ts";
import { ChannelLog, say } from "./posting.ts";
import { SettingsOf } from "./settings.ts";
import { ChannelStore, serveStore } from "./store.ts";

export default defineFacet((host) => {
	serveStore(host);
	serveChannelRow(host);
	serveThread(host);
	serveHandles(host);
	serveMarks(host, [ReadUpTo]);
	serveSelections(host, [ChannelsBelow]);
	thingServer(host, ChannelKind, {
		values: [SettingsOf],
		implement: ({ thing: channel, workspace, self }) => {
			const store = self.get(ChannelStore, {});
			const row = self.get(ChannelRow, {});
			const top = self.list("messages", [[store.top.of, { channel }]], { first: PAGE });
			return {
				messages: () => top.value,
				more: ({ to }, ctx) => loadMore(top, to, ctx),
				post: (post, ctx) =>
					runRoam(
						say(authorOf(ctx.principal), post).pipe(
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
