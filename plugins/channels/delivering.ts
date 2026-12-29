// Putting a channel message in front of its session's agent, as its author. Effects over `Mail`, which the server makes
// (`mailroom.ts`). A message is placed once however often it is tried: its place in the channel is its id.
import { isChordError, type PersonId, type SessionId } from "@earendil-works/pi-roam/v1";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type { RoamError } from "../../shared/roam.ts";
import { agentText, type Said } from "./agent-text.ts";
import type { ChannelId, MessageSpot, Reason } from "./contract.ts";
import type { Form } from "./settings.ts";
import { ACCESS_MS, AGAIN_MS, DELIVERY_MS } from "./pace.ts";

/** A message of the thread, as the digest reads it: `person` null for an agent's or the plugin's. */
export type InThread = Said & { readonly person: PersonId | null };

/** A message on its way, with what goes along. */
export type Letter = {
	readonly channel: ChannelId;
	readonly channelName: string;
	readonly root: number;
	readonly n: number;
	readonly session: SessionId;
	readonly author: { readonly person: PersonId; readonly name: string };
	readonly whenBusy: "steer" | "followUp";
	readonly words: string;
	readonly pressed: boolean;
	/** What was said in the thread that the session hasn't heard: the newest at most, oldest first. */
	readonly before: readonly InThread[];
	/** How many more there are. */
	readonly earlier: number;
	/** Whether the channel is a Global one, which everyone in this Pi reads. */
	readonly isGlobal: boolean;
	/** How the channel gives the answer. */
	readonly form: Form;
};

/** How often what became of a letter is stored again when that failed: for about a minute. */
const STORE_TRIES = 6;

/** Why a letter isn't tried again. */
export class Undeliverable extends Schema.TaggedError<Undeliverable, { readonly brand: unique symbol }>()(
	"Undeliverable",
	{
		reason: Schema.Literals(["no-send", "unreachable", "archived"]),
	},
) {}

export class Mail extends Context.Service<
	Mail,
	{
		/** Whether `person` may send to `session`'s agent now. */
		maySend(session: SessionId, person: PersonId): Effect.Effect<boolean, RoamError>;
		/** Runs until `person` may no longer send there. */
		lost(session: SessionId, person: PersonId): Effect.Effect<void, RoamError>;
		isArchived(session: SessionId): Effect.Effect<boolean, RoamError>;
		/** Puts `text` in front of the agent, the entry in the transcript `spot`'s with the words. */
		send(letter: Letter, text: string, spot: MessageSpot): Effect.Effect<void, RoamError>;
		/** Whether the message is in the transcript. */
		isPlaced(letter: Letter): Effect.Effect<boolean, RoamError>;
		delivered(letter: Letter): Effect.Effect<void, RoamError>;
		notDelivered(letter: Letter, reason: Reason): Effect.Effect<void, RoamError>;
	}
>()("regolith.channels/Mail") {}

/** Who in `letter`'s thread may send to its session, so that their words may reach its agent. */
const heard = Effect.fnUntraced(function* ({ session, before }: Letter) {
	const mail = yield* Mail;
	const people = new Set(before.flatMap(({ person }) => (person === null ? [] : [person])));
	const may = new Set<PersonId>();
	for (const person of people) {
		// No answer in time counts as no.
		const allowed = yield* mail.maySend(session, person).pipe(
			Effect.timeout(ACCESS_MS),
			Effect.orElseSucceed(() => false),
		);
		if (allowed) may.add(person);
	}
	return before.filter(({ person }) => person !== null && may.has(person));
});

const once = Effect.fnUntraced(function* (letter: Letter) {
	const mail = yield* Mail;
	const { session, author, channel, root, n, words } = letter;
	// An archive takes everyone's Send with it.
	const mayNot = Effect.flatMap(mail.isArchived(session), (archived) =>
		Effect.fail(new Undeliverable({ reason: archived ? "archived" : "no-send" })),
	);
	if (!(yield* mail.maySend(session, author.person))) return yield* mayNot;
	const said = yield* heard(letter);
	const leftOut = letter.earlier + letter.before.length - said.length;
	const text = agentText({
		channel: letter.channelName,
		root,
		n,
		words,
		pressed: letter.pressed,
		before: said,
		leftOut,
		form: letter.form,
		isGlobal: letter.isGlobal,
	});
	// Send taken away while it is on its way stops it.
	yield* Effect.raceFirst(
		mail.send(letter, text, { channel, root, n }),
		mail.lost(session, author.person).pipe(Effect.andThen(mayNot)),
	);
});

/** Delivers `letter`, trying again after a while, or says that and why it could not. */
export const deliver = Effect.fnUntraced(function* (letter: Letter) {
	const mail = yield* Mail;
	const attempt = once(letter).pipe(Effect.timeout(DELIVERY_MS));
	const tries = AGAIN_MS.reduce(
		(before, pause) =>
			before.pipe(
				Effect.catchIf(
					(error) => error._tag !== "Undeliverable" && !isRefusal(error),
					() => Effect.sleep(pause).pipe(Effect.andThen(attempt)),
				),
			),
		attempt,
	);
	const failed: Reason | null = yield* tries.pipe(
		Effect.as(null),
		Effect.catch((error) =>
			error._tag === "Undeliverable" ? Effect.succeed<Reason>(error.reason) : unreached(letter),
		),
	);
	const stored = failed === null ? mail.delivered(letter) : mail.notDelivered(letter, failed);
	// Unsaid, the run would hold its place under the cap until the server starts again.
	yield* Effect.retry(stored, { schedule: Schedule.exponential("1 second"), times: STORE_TRIES });
});

/**
 * Why `letter` didn't get through; null: it did, for a try that got no answer in time may have placed it. An archive may
 * refuse a message before its lost Send is seen.
 */
const unreached = Effect.fnUntraced(function* (letter: Letter) {
	const mail = yield* Mail;
	const no = Effect.orElseSucceed(() => false);
	if (yield* mail.isArchived(letter.session).pipe(no)) return "archived" satisfies Reason;
	if (yield* mail.isPlaced(letter).pipe(Effect.timeout(DELIVERY_MS), no)) return null;
	return "unreachable" satisfies Reason;
});

/** Whether Pi Roam refused the message itself: the same again would be refused again. */
function isRefusal(error: { readonly cause?: unknown }): boolean {
	return isChordError(error.cause, "invalid") || isChordError(error.cause, "forbidden");
}
