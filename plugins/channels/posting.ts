// What posting a message does. Effects over a `ChannelLog`, which the server makes for one call to one channel
// (`channel-log.ts`).
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { denial, refusal, type RoamError } from "../../shared/roam.ts";
import {
	type AnswerSpot,
	type Audience,
	type Author,
	type ChannelId,
	MESSAGE_BYTES_MAX,
	type MessageKind,
} from "./contract.ts";
import { type Allowance, POSTS_MAX, POSTS_MS } from "./allowance.ts";
import { wordsOf } from "./agent-text.ts";
import { messages } from "./messages.ts";
import { background, reported } from "./reported.ts";
import { handlesIn, type Pressed, start } from "./starting.ts";
import { bytesOf } from "./telling.ts";
import { overLimit } from "./wording.ts";

export type NewMessage = {
	/** 0: at the top level. */
	readonly root: number;
	readonly author: Author;
	readonly kind: MessageKind;
	readonly parts: readonly SendPart[];
	readonly audience: Audience;
	readonly answer: AnswerSpot | null;
	/** The button its author pressed to send it. */
	readonly pressed: Pressed | null;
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
export const say = Effect.fnUntraced(function* (
	author: Author,
	{ root, parts, audience }: Post,
	pressed: Pressed | null = null,
) {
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
	const message: NewMessage = { root, author, kind: "said", parts, audience: audienceOf, answer: null, pressed };
	// Only a person starts work: a handle an agent names is a word.
	const [handle, second] = author.kind === "person" ? handlesIn(parts) : [];
	if (second !== undefined)
		return yield* refusal("channels: two handles", { message: messages.message("twoHandles") });
	const log = yield* ChannelLog;
	if (author.kind === "person" && handle !== undefined)
		return yield* start(message, author, handle, (n) => told(log, n, true));
	return yield* store(message);
});

const isoOf = (at: number): string => new Date(at).toISOString();

/** Posts what the agents of a session said, if it isn't too much for whom it is, nor too often. */
export const sayAsAgent = Effect.fnUntraced(function* (
	author: Extract<Author, { kind: "agent" }>,
	post: Post,
	posts: Allowance,
	channel: ChannelId,
) {
	const { session } = author;
	// The agent reads the refusal itself, so the words are for it.
	const problem = overLimit(wordsOf(post.parts), post.audience);
	if (problem !== undefined) return yield* refusal(`channels: ${problem}`, { message: messages.message("tooLong") });
	const again = posts.take(session, channel, yield* Clock.currentTimeMillis);
	if (again !== undefined)
		return yield* refusal(
			`channels: a session posts at most ${POSTS_MAX} messages in ${POSTS_MS / 60_000} minutes in a channel. ` +
				`Yours may again at ${isoOf(again)}.`,
			{ message: messages.message("tooOften") },
		);
	return yield* say(author, post).pipe(Effect.tapError(() => Effect.sync(() => posts.giveBack(session, channel))));
});

/** Stores `message` and tells of it, in one piece: one told to nobody would leave everyone without its unread dot. */
const store = Effect.fnUntraced(function* (message: NewMessage) {
	const log = yield* ChannelLog;
	const n = yield* log.add(message);
	if (n === 0)
		return yield* refusal(`channels: no thread ${message.root}`, { message: messages.message("threadGone") });
	yield* told(log, n, message.author.kind === "person");
	return n;
}, background);

/**
 * Marks message `n` as seen by its author, if it is `byPerson`, then has every list say it is there: the other way round
 * one's own message would show as unread for a moment. The message stands whatever becomes of these two, so neither
 * fails the post: its author would send it again.
 */
const told = Effect.fnUntraced(function* (log: ChannelLog["Service"], n: number, byPerson: boolean) {
	if (byPerson) yield* reported("the author's mark after a post", log.seen(n));
	yield* reported("the channel's row after a post", log.publish);
});
