// Putting what a person wrote in Raven in front of the agent: shown to them first, sent as it was shown, and marked as
// sent in Raven only once the conversation has it.
import { createHash, randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { refusal, RoamContext, type RoamError } from "../../shared/roam.ts";
import { messages } from "./messages.ts";
import type { Preview, Proposal } from "./own.ts";

/** Raven's program where the conversation works. */
export class Raven extends Context.Service<
	Raven,
	{ call(method: string, input: unknown): Effect.Effect<unknown, RoamError> }
>()("regolith/raven/Raven") {}

/** The conversation, spoken to as the person. */
export class Conversation extends Context.Service<
	Conversation,
	{
		/** Does nothing for a `requestId` it has had. */
		say(message: { readonly text: string; readonly requestId: string }): Effect.Effect<void, RoamError>;
	}
>()("regolith/raven/Conversation") {}

type Draft = { readonly proposal: Proposal; readonly ticket: string; readonly text: string; sent: boolean };
/** What was shown and isn't through yet, each by a name of its own that never gets another text. */
export type Drafts = Map<string, Draft>;

/** How many are kept: one is open at a time on a page, and a person has few pages. */
const KEPT = 16;

/** How long marking may take, which doesn't end with its caller. */
const MARKING_MS = 60_000;

const Prepared = Schema.Struct({
	ticket: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128)),
	// What Pi takes as one message.
	text: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(1_000_000)),
});

/** Raven's answer as `schema`, or a refusal: the program is another's, and may be of another version. */
export const answerAs =
	<A>(schema: Schema.Decoder<A>) =>
	(answer: unknown): Effect.Effect<A, RoamError> =>
		Schema.decodeUnknownEffect(schema)(answer).pipe(
			Effect.mapError(() =>
				refusal("raven: an answer of another shape than expected", { message: messages.message("badAnswer") }),
			),
		);

const ask = Effect.fnUntraced(function* (proposal: Proposal) {
	const raven = yield* Raven;
	return yield* Effect.flatMap(raven.call("prepare", proposal), answerAs(Prepared));
});

export const prepare = Effect.fnUntraced(function* (
	drafts: Drafts,
	proposal: Proposal,
): Effect.fn.Return<Preview, RoamError, Raven> {
	const { ticket, text } = yield* ask(proposal);
	const id = randomUUID();
	drafts.set(id, { proposal, ticket, text, sent: false });
	for (const oldest of drafts.keys()) {
		if (drafts.size <= KEPT) break;
		drafts.delete(oldest);
	}
	return { draft: id, text };
});

const changed = refusal("raven: what was shown is not what would be sent", {
	message: messages.message("changed"),
});

/**
 * What the conversation tells a message it has had by. Raven chooses the ticket, and runs on a machine that may not be
 * trusted: another text under an old ticket is another message.
 */
const requestIdOf = ({ ticket, text }: Draft) =>
	createHash("sha256")
		.update(JSON.stringify([ticket, text]))
		.digest("hex");

export const send = Effect.fnUntraced(function* (
	drafts: Drafts,
	id: string,
): Effect.fn.Return<unknown, RoamError, Raven | Conversation> {
	const draft = drafts.get(id);
	if (draft === undefined) return yield* changed;
	if (draft.sent) {
		// A Raven that started anew since knows the ticket only once it is asked for it. One that marked it already says
		// that nothing waits, and answers the mark again.
		yield* Effect.ignore(ask(draft.proposal));
	} else {
		// Also finds out, before anything is sent, that Raven runs and the conversation still works there.
		const now = yield* ask(draft.proposal);
		if (now.ticket !== draft.ticket || now.text !== draft.text) return yield* changed;
	}
	return yield* Effect.uninterruptibleMask((restore) => delivered(drafts, id, draft, restore));
});

const delivered = Effect.fnUntraced(function* (
	drafts: Drafts,
	id: string,
	draft: Draft,
	restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
) {
	const conversation = yield* Conversation;
	const raven = yield* Raven;
	// Ends with its caller: someone who may no longer send, or left, sends nothing. If it was placed all the same, the
	// next try places it no second time.
	if (!draft.sent) yield* restore(conversation.say({ text: draft.text, requestId: requestIdOf(draft) }));
	draft.sent = true;
	// From here on it is said, so Raven hears of it whoever left meanwhile.
	const marking = withAbortSignal(AbortSignal.timeout(MARKING_MS), BACKGROUND_CONTEXT);
	const receipt = yield* raven.call("ack", { ticket: draft.ticket }).pipe(
		Effect.provideService(RoamContext, marking),
		Effect.mapError(() => refusal("raven: sent, but not marked as sent", { message: messages.message("notMarked") })),
	);
	drafts.delete(id);
	return receipt;
});
