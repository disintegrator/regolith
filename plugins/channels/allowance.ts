// How often the agents of one session may post in one channel, and how often a seat's worker is started again. In memory:
// a server that starts forgets it.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ChannelId } from "./contract.ts";

/** How many posts in how long: our choice, enough to report and too few to fill a channel. */
export const POSTS_MAX = 10;
export const POSTS_MS = 10 * 60_000;

/** What was done in the last `ms`, at most `max` times; `now` in ms. */
export function allowance(max = POSTS_MAX, ms = POSTS_MS) {
	const posts = new Map<string, number[]>();
	const keyOf = (session: SessionId, channel: ChannelId) => `${session} ${channel}`;
	const recent = (key: string, now: number) => (posts.get(key) ?? []).filter((at) => at > now - ms);
	return {
		/** When the session may post again; undefined: now, and this post is counted. */
		take(session: SessionId, channel: ChannelId, now: number): number | undefined {
			const key = keyOf(session, channel);
			const its = recent(key, now);
			if (its.length >= max) return its[0]! + ms;
			posts.set(key, [...its, now]);
			// Of sessions that post no more, nothing stays.
			for (const other of posts.keys()) if (recent(other, now).length === 0) posts.delete(other);
			return undefined;
		},
		/** The post counted last was refused after all. */
		giveBack(session: SessionId, channel: ChannelId): void {
			posts.get(keyOf(session, channel))?.pop();
		},
	};
}
export type Allowance = ReturnType<typeof allowance>;
