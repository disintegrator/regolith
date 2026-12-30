// Pressing a button: its text sent as the presser's own message, through the same code and by the same checks. The
// button is marked as pressed in the transaction that stores the message, so of two presses one counts.
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import * as Effect from "effect/Effect";
import { denial } from "../../shared/roam.ts";
import { type Author, type HandleId, HandleMention } from "./contract.ts";
import { messages } from "./messages.ts";
import { ChannelLog, requestOf, say } from "./posting.ts";
import { Kickoff, openButton, sessionGone } from "./starting.ts";

/** Presses button `action` of message `n` for `by`, who sees the channel from `workspace`; answers where its text went. */
export const press = Effect.fnUntraced(function* (
	by: Author,
	{ n, action, requestId }: { readonly n: number; readonly action: string; readonly requestId?: string | undefined },
	workspace: WorkspaceId,
) {
	if (by.kind !== "person")
		return yield* denial("channels: only people press a button", { message: messages.message("onlyPeoplePress") });
	const request = requestOf(requestId, ["press", n, action]);
	// Pressed before: by now its button is used.
	const place = yield* (yield* ChannelLog).sent(by, request);
	if (place !== null) return place;
	const kickoff = yield* Kickoff;
	const button = yield* openButton(n, action);
	// The thread's own run, or a thread of its own.
	const root = button.handle === null ? yield* kickoff.threadOf(n, action) : 0;
	const to = button.handle ?? (yield* kickoff.run(root))?.handle;
	if (to === undefined) return yield* sessionGone;
	// An id the server resolved when it was offered. What the agent wrote is words, whatever it looks like.
	const mention = mentionPart(HandleMention, { workspace, thing: to.handle as HandleId }, to.name);
	const parts = [mention, " ", button.text];
	const pressed = { button: { n, id: action, handle: to.name }, request };
	const sent = yield* say(by, { root, parts, audience: "everyone" }, pressed);
	return { root: root === 0 ? sent : root, n: sent };
});
