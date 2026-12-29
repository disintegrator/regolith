// The two lists of messages a page holds: a channel's top level and an open thread. Both grow by asking for more.
import {
	allow,
	type Context,
	deny,
	type FacetHost,
	type JsonValue,
	type ListHandle,
	type PiRoamPrincipal,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { callerOfPrincipal, givesTo } from "@earendil-works/pi-roam/v1/server";
import { ChannelKind, PAGE, Thread, type TopMessage } from "./contract.ts";
import { messages } from "./messages.ts";
import { ChannelStore } from "./store.ts";

/** Loads the next page of `list`, or as many as it takes to have message `to`. */
export async function loadMore(
	list: ListHandle<{ readonly n: number }>,
	to: number | undefined,
	ctx: Context,
): Promise<null> {
	if (to === undefined) return list.more(ctx);
	for (;;) {
		const { rows, moreAfter } = list.value.value;
		const oldest = rows.at(-1);
		if (!moreAfter || oldest === undefined || oldest.n <= to) return null;
		await list.more(ctx);
	}
}

export function serveThread(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		Thread,
		({ channel, root }, _principal, _admitted, self) => {
			const store = self.get(ChannelStore, {});
			const first = self.liveQuery(store.top.one, { channel, n: root }, { first: 1 });
			const replies = self.list("replies", [[store.replies.of, { channel, root }]], { first: PAGE });
			return {
				// A mention's subject is JSON, which its schema (`unknown`) doesn't say.
				first: self.derive([first], ([{ rows }]) => (rows[0] ?? null) as JsonValue) as Watchable<TopMessage | null>,
				replies: replies.value,
				more: ({ to }, ctx) => loadMore(replies, to, ctx),
			};
		},
		{
			// As the channel itself lets them read it where they see it: live, so a Read taken away ends the hold.
			admit: ({ workspace, channel }, principal, self) =>
				self.derive([givesTo(self, workspace, callerOfPrincipal(principal))], ([given]) => {
					const answer = given[channel];
					return answer?.kind === ChannelKind.name && answer.ticks.includes("read")
						? allow({})
						: deny("channels: no Read on this channel here", messages.message("noAccess"));
				}),
		},
	);
}
