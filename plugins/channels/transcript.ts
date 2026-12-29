// A session's transcript as the server reads it. To read it wakes the session's worker.
import {
	type Ctx,
	type PiRoamPrincipal,
	type SessionId,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { AgentConversation, type SessionSummary } from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import * as Effect from "effect/Effect";
import { fromRoam } from "../../shared/roam.ts";
import { counts, isMessage } from "./answers.ts";
import type { FollowedRun } from "./run-rows.ts";

type Root = Pick<Ctx<PiRoamPrincipal>, "get">;

/** The main conversation's entries before entry `before` (0: the newest), at most 100, oldest first. */
export const page = (root: Root, session: SessionId, before: number, limit: number) =>
	fromRoam(async (ctx) => {
		const place = await root.get(Workspace, { workspace: session });
		const { summary } = await until(place.activity!, (now) => now.summary !== null, ctx);
		const { main } = summary as SessionSummary;
		const conversation = await root.get(AgentConversation, { session, conversation: main });
		const bound = before === 0 ? {} : { maxEntry: (before - 1) as EntryRecord["id"] };
		const found = await withTicks(conversation, "read")!.entries({ order: "descending", limit, ...bound }, ctx);
		// Durable's own entries, sent without a schema.
		return { items: found.items as EntryRecord[], more: found.more };
	});

/** The inputs and the agent's messages since the newest answer that was read of the run, oldest first. */
export const heard = Effect.fnUntraced(function* (
	root: Root,
	session: SessionId,
	{ channel, settledUpTo }: Pick<FollowedRun, "channel" | "settledUpTo">,
) {
	const found: EntryRecord[] = [];
	for (let before = 0; ;) {
		const { items, more } = yield* page(root, session, before, 100);
		const from =
			settledUpTo < 0
				? items.findIndex((entry) => isMessage(entry, { channel, n: -settledUpTo }))
				: items.findIndex(({ id }) => id > settledUpTo);
		if (from >= 0) found.unshift(...items.slice(from).filter(counts));
		else if (settledUpTo < 0) found.unshift(...items.filter(counts));
		if (settledUpTo < 0 ? from >= 0 : from !== 0) return found;
		// The message to begin with isn't there yet.
		if (!more) return settledUpTo < 0 ? [] : found;
		before = items[0]?.id ?? 0;
	}
});
