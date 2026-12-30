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
import { ACTIONS_MAX, ChannelKind, PAGE, Thread, type TopMessage } from "./contract.ts";
import { messages } from "./messages.ts";
import { ChannelStore } from "./store.ts";

/**
 * Loads the next page of `list`, or as many as it takes to have message `to`. `beside`: lists with at most as many rows for
 * each of `list`'s as its page is larger, in the same order: so page for page they have those of every row loaded.
 */
export async function loadMore(
	list: ListHandle<{ readonly n: number }>,
	to: number | undefined,
	ctx: Context,
	...beside: readonly ListHandle<unknown>[]
): Promise<null> {
	const more = async () => {
		for (const each of beside) await each.more(ctx);
		return list.more(ctx);
	};
	if (to === undefined) return more();
	for (;;) {
		const { rows, moreAfter } = list.value.value;
		const oldest = rows.at(-1);
		if (!moreAfter || oldest === undefined || oldest.n <= to) return null;
		await more();
	}
}

export function serveThread(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		Thread,
		({ channel, root }, _principal, _admitted, self) => {
			const store = self.get(ChannelStore, {});
			const first = self.liveQuery(store.top.one, { channel, n: root }, { first: 1 });
			const run = self.liveQuery(store.runs.one, { channel, root }, { first: 1 });
			const replies = self.list("replies", [[store.replies.of, { channel, root }]], { first: PAGE });
			const actions = self.list("actions", [[store.actions.of, { channel, root }]], { first: PAGE * ACTIONS_MAX });
			const team = self.liveQuery(store.teams.one, { channel, root }, { first: 1 });
			const questions = self.list("questions", [[store.questions.of, { channel, root }]], { first: PAGE });
			return {
				team: self.derive([team], ([{ rows }]) => rows[0] ?? null),
				questions: questions.value,
				// A mention's subject is JSON, which its schema (`unknown`) doesn't say.
				first: self.derive([first], ([{ rows }]) => (rows[0] ?? null) as JsonValue) as Watchable<TopMessage | null>,
				run: self.derive([run], ([{ rows }]) => rows[0] ?? null),
				replies: replies.value,
				actions: actions.value,
				more: ({ to }, ctx) => loadMore(replies, to, ctx, actions, questions),
			};
		},
		{
			// As the channel itself lets them read it where they see it: live, so a Read taken away ends the hold.
			// A page from before teams: it holds what it knows, and nothing of that has changed.
			accepts: { 1: {} },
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
