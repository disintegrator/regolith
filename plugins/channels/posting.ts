// What posting a message does. Effects over a `ChannelLog`, which the server makes for one call to one channel
// (`channel-log.ts`).
import { BACKGROUND_CONTEXT, reportError } from "@earendil-works/pi-roam/v1";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { denial, refusal, RoamContext, type RoamError } from "../../shared/roam.ts";
import { type AnswerSpot, type Audience, type Author, MESSAGE_BYTES_MAX, type MessageKind } from "./contract.ts";
import { messages } from "./messages.ts";

export type NewMessage = {
	/** 0: at the top level. */
	readonly root: number;
	readonly author: Author;
	readonly kind: MessageKind;
	readonly parts: readonly SendPart[];
	readonly audience: Audience;
	readonly answer: AnswerSpot | null;
};

/** What a caller posts. */
export type Post = Pick<NewMessage, "root" | "parts" | "audience">;

export class ChannelLog extends Context.Service<
	ChannelLog,
	{
		/** Adds a message and answers its number; 0 when its thread isn't there. */
		add(message: NewMessage): Effect.Effect<number, RoamError>;
		/** Raises the caller's own mark to message `n`; only a person has one. */
		seen(n: number): Effect.Effect<void, RoamError>;
		/** Has every list say what is newest in the channel now. */
		readonly publish: Effect.Effect<void, RoamError>;
	}
>()("regolith.channels/ChannelLog") {}

/** Posts what `author` said and answers its number. */
export const say = Effect.fnUntraced(function* (author: Author, { root, parts, audience }: Post) {
	if (author.kind === "plugin")
		return yield* denial("channels: only people and agents post", { message: messages.message("notYours") });
	if (parts.every((part) => Predicate.isString(part) && part.trim() === ""))
		return yield* refusal("channels: an empty message", { message: messages.message("nothingWritten") });
	if (bytesOf(parts) > MESSAGE_BYTES_MAX)
		return yield* refusal(`channels: a message is at most ${MESSAGE_BYTES_MAX} bytes of JSON`, {
			message: messages.message("tooLong"),
		});
	// People write to everyone; an agent says whom it writes to.
	const audienceOf = author.kind === "person" ? "everyone" : audience;
	return yield* stored({ root, author, kind: "said", parts, audience: audienceOf, answer: null });
});

/**
 * Stores `message` and tells of it, in one piece: once begun it is done to its end, also when the caller goes away. A
 * message stored and told to nobody would leave everyone without its unread dot.
 */
const stored = Effect.fnUntraced(
	function* (message: NewMessage) {
		const log = yield* ChannelLog;
		const n = yield* log.add(message);
		if (n === 0)
			return yield* refusal(`channels: no thread ${message.root}`, { message: messages.message("threadGone") });
		// The mark first: published before it, one's own message would show as unread for a moment. The message stands
		// whatever becomes of these two, so neither fails the post: its author would send it again.
		if (message.author.kind === "person") yield* reported("the author's mark after a post", log.seen(n));
		yield* reported("the channel's row after a post", log.publish);
		return n;
	},
	Effect.provideService(RoamContext, BACKGROUND_CONTEXT),
	Effect.uninterruptible,
);

const reported = (what: string, effect: Effect.Effect<void, RoamError>) =>
	effect.pipe(
		Effect.catch(({ cause }) => Effect.sync(() => reportError(`channels: ${what}`, cause, BACKGROUND_CONTEXT))),
	);

/** The size of `parts` as they are sent to a page. */
function bytesOf(parts: readonly SendPart[]): number {
	return Buffer.byteLength(JSON.stringify(parts));
}
