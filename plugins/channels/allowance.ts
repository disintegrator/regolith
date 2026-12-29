// How often the agents of one session may post in one channel. In memory: a server that starts forgets it.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ChannelId } from "./contract.ts";

/** How many posts in how long: our choice, enough to report and too few to fill a channel. */
export const POSTS_MAX = 10;
export const POSTS_MS = 10 * 60_000;

/** The posts of the last while; `now` in ms. */
export function allowance() {
	const posts = new Map<string, number[]>();
	const keyOf = (session: SessionId, channel: ChannelId) => `${session} ${channel}`;
	const recent = (key: string, now: number) => (posts.get(key) ?? []).filter((at) => at > now - POSTS_MS);
	return {
		/** When the session may post again; undefined: now, and this post is counted. */
		take(session: SessionId, channel: ChannelId, now: number): number | undefined {
			const key = keyOf(session, channel);
			const its = recent(key, now);
			if (its.length >= POSTS_MAX) return its[0]! + POSTS_MS;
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
