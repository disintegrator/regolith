// What the agents of a session read of a channel: other people's words, with who said each and whether they may send to
// these agents. An Effect over a `Library`, which the server makes for one call (`library.ts`).
import type { PersonId, SessionId } from "@earendil-works/pi-roam/v1";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { refusal, type RoamError } from "../../shared/roam.ts";
import { wordsOf } from "./agent-text.ts";
import { type Heard, HEARD_MAX, type TopMessage } from "./contract.ts";
import { bytesOf, cutTo } from "./telling.ts";

/** How much is given at a time: more than a message may have, so each comes whole. */
const BYTES_MAX = 30_000;

export class Library extends Context.Service<
	Library,
	{
		/** The messages of thread `root` (0: the top level) before `before`, newest first; a thread's first one last. */
		older(root: number, before: number, limit: number): Effect.Effect<readonly TopMessage[], RoamError>;
		/** The thread message `n` is a reply in; 0: it is at the top level; null: there is no such message. */
		threadOf(n: number): Effect.Effect<number | null, RoamError>;
		/** Whether `person` may send to the reading session's agents; no answer in time counts as no. */
		maySend(person: PersonId): Effect.Effect<boolean, RoamError>;
	}
>()("regolith.channels/Library") {}

export const read = Effect.fnUntraced(function* ({
	root,
	before = Number.MAX_SAFE_INTEGER,
	limit = HEARD_MAX,
}: {
	readonly root: number;
	readonly before?: number | undefined;
	readonly limit?: number | undefined;
}) {
	const library = yield* Library;
	const its = root === 0 ? 0 : yield* library.threadOf(root);
	if (its === null) return yield* refusal(`channels: there is no message ${root} here`);
	// An agent that takes a reply for a thread would read that nobody answered.
	if (its !== 0)
		return yield* refusal(`channels: message ${root} is no thread: it is a reply in the thread of message ${its}`);
	const found = yield* library.older(root, before, limit + 1);
	const people = new Set(found.flatMap(({ author }) => (author.kind === "person" ? [author.person] : [])));
	const answers = yield* Effect.forEach(
		people,
		(person) => Effect.map(library.maySend(person), (may) => (may ? [person] : [])),
		{ concurrency: "unbounded" },
	);
	const may = new Set(answers.flat());
	const messages: Heard[] = [];
	let left = BYTES_MAX;
	for (const message of found.slice(0, limit)) {
		const heard = heardOf(message, may);
		const over = bytesOf(heard) > left;
		// The next page begins with it, unless nothing would ever fit.
		if (over && messages.length > 0) break;
		messages.unshift(over ? { ...heard, text: cutTo(heard.text, BYTES_MAX / 2).text, cut: true } : heard);
		left -= bytesOf(messages[0]);
	}
	return { messages, older: messages.length < found.length };
});

function heardOf(message: TopMessage, may: ReadonlySet<PersonId>): Heard {
	const { n, root, author, kind, audience, at, parts, answer, cut, replies, notice, pressed } = message;
	const words = wordsOf(parts);
	return {
		message: n,
		thread: root === 0 ? n : root,
		from: author.kind === "person" ? author.name : author.kind === "agent" ? author.handle : "",
		by: author.kind === "plugin" ? "channels" : author.kind,
		...(author.kind === "agent" ? { session: author.session as SessionId } : {}),
		at: new Date(at).toISOString(),
		for: audience,
		text: notice === null ? words : `${notice.about}: ${notice.reason}`,
		...(kind === "answer" && (words === "" || cut) && answer !== null ? { answerIn: answer.session } : {}),
		...(replies === 0 ? {} : { replies }),
		...(pressed ? { pressed } : {}),
		maySend: author.kind === "person" && may.has(author.person),
	};
}
