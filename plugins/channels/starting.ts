// Starting work: what a message that names a handle does, and trying a run again that could not start. Effects over a
// `Kickoff`, which the server makes for one person's call to one channel (`kickoff.ts`).
//
// Everything is checked first, and a refusal stores nothing. From the moment the message and its run are stored, the call
// answers the message's number, whatever becomes of the work: the card says it, and a rejected call would have its author
// send the message again. It is also done to its end when the caller goes away: a run left between two steps would hold
// a place under the channel's cap.
import {
	BACKGROUND_CONTEXT,
	isChordError,
	type PersonId,
	reportError,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { WorkspaceMention } from "@earendil-works/pi-roam/v1/mentions";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import { denial, refusal, type RoamError } from "../../shared/roam.ts";
import {
	type Action,
	type Author,
	type Brief,
	type HandleId,
	HandleMention,
	type Reason,
	type RunCard,
} from "./contract.ts";
import { messages } from "./messages.ts";
import type { NewMessage } from "./posting.ts";
import { ACCESS_MS } from "./pace.ts";
import type { NotBegun, NotTaken } from "./run-rows.ts";
import { background, reported } from "./reported.ts";

type Person = Extract<Author, { kind: "person" }>;

/** A handle the caller may start work with where the channel lives, as the server knows it now. */
export type Ready = {
	readonly handle: HandleId;
	readonly name: string;
	readonly brief: Brief;
	/** What it works with: its own, or what new sessions there start with. */
	readonly model: ModelChoice;
	readonly cap: number;
	/** Where its session is made. */
	readonly place: WorkspaceId;
	/** The place's name, if the message had to name it. */
	readonly placeName: string | null;
};

export class Kickoff extends Context.Service<
	Kickoff,
	{
		run(root: number): Effect.Effect<RunCard | null, RoamError>;
		/** The handle's name, where the caller has it at the channel's place. */
		named(handle: HandleId): Effect.Effect<string, RoamError>;
		/**
		 * The handle, once the caller may start work with it where `parts` say: a role, the handle and a model are there.
		 * That is the channel's own place, and for a Global one the project they name.
		 */
		ready(handle: HandleId, parts: readonly SendPart[]): Effect.Effect<Ready, RoamError>;
		/** Stores the message and its run at once; answers its number, or why there is no run. `sent`: it was before. */
		begin(
			message: NewMessage,
			by: Person,
			ready: Ready,
		): Effect.Effect<number | NotBegun | { readonly sent: number }, RoamError>;
		/** Has a run that could not start begin again, once however many ask at a time. */
		beginAgain(root: number, cap: number): Effect.Effect<"begun" | "full" | "not-waiting", RoamError>;
		/** Button `id` of message `n`; null: there is none. */
		button(n: number, id: string): Effect.Effect<Action | null, RoamError>;
		/** The thread message `n`, which has a button, is in. */
		threadOf(n: number, id: string): Effect.Effect<number, RoamError>;
		/** What message `n` says. */
		words(n: number): Effect.Effect<readonly SendPart[], RoamError>;
		/** Makes the session as the caller, by their own rights. */
		makeSession(name: string, ready: Ready): Effect.Effect<SessionId, RoamError>;
		link(root: number, session: SessionId): Effect.Effect<void, RoamError>;
		/** Gives the session its instructions, as the caller, unless it has them. */
		instruct(session: SessionId, ready: Ready): Effect.Effect<void, RoamError>;
		/** Puts message `n` on its way to the session. */
		queue(root: number, n: number): Effect.Effect<void, RoamError>;
		/** Stores a follow-up and puts it on its way at once; answers its number, or why the run takes none. */
		followUp(message: NewMessage): Effect.Effect<number | NotTaken, RoamError>;
		/** Whether `person` may send to the session's agent; no answer in time counts as no. */
		maySend(session: SessionId, person: PersonId): Effect.Effect<boolean, RoamError>;
		isArchived(session: SessionId): Effect.Effect<boolean, RoamError>;
		couldNotStart(root: number, reason: Reason): Effect.Effect<void, RoamError>;
	}
>()("regolith.channels/Kickoff") {}

/** The handles `parts` mention, each once: by the id alone, for a page writes the label. */
export function handlesIn(parts: readonly SendPart[]): HandleId[] {
	const found = new Set<HandleId>();
	for (const part of parts) {
		if (Predicate.isString(part) || part.type !== HandleMention.name) continue;
		// Of the type's schema or not: an id of no handle is none the caller has.
		const { thing } = (part.subject ?? {}) as { readonly thing?: unknown };
		if (Predicate.isString(thing)) found.add(thing as HandleId);
	}
	return [...found];
}

/** The places `parts` mention, each once, by the id alone. */
export function placesIn(parts: readonly SendPart[]): WorkspaceId[] {
	const found = new Set<WorkspaceId>();
	for (const part of parts) {
		if (Predicate.isString(part) || part.type !== WorkspaceMention.name) continue;
		// Of the type's schema or not: an id of no place is none the caller has.
		const { workspace } = (part.subject ?? {}) as { readonly workspace?: unknown };
		if (Predicate.isString(workspace)) found.add(workspace as WorkspaceId);
	}
	return [...found];
}

/** Has `message`, a reply in the thread of `run` that names `handle`, go to the run's session; answers its number. */
const goOn = Effect.fnUntraced(function* (
	run: RunCard,
	message: NewMessage,
	by: Person,
	handle: HandleId,
	stored: (n: number) => Effect.Effect<void>,
) {
	const kickoff = yield* Kickoff;
	if (run.handle.handle !== handle) {
		const name = yield* kickoff.named(handle);
		return yield* refusal("channels: another handle's thread", {
			message: messages.message("otherHandle", run.handle.name, name),
		});
	}
	if (run.standing === "gone") return yield* sessionGone;
	if (run.standing === "could-not-start") return yield* neverStarted;
	const session = run.session ?? (yield* made(run.root));
	if (!(yield* kickoff.maySend(session, by.person))) {
		// An archive takes everyone's Send with it.
		if (yield* kickoff.isArchived(session))
			return yield* refusal("channels: an archived session", { message: messages.message("sessionArchived") });
		return yield* denial("channels: no Send on this session", { message: messages.message("mayNotSend") });
	}
	return yield* Effect.gen(function* () {
		// By the name the run has: the handle may be renamed, disabled or gone since.
		const parts = labelled(message.parts, { handle, name: run.handle.name });
		const n = yield* kickoff.followUp({ ...message, parts });
		if (n === "gone") return yield* sessionGone;
		if (n === "not-started") return yield* neverStarted;
		if (n === "pressed") return yield* notOpen(message.pressed);
		yield* stored(n);
		return n;
	}).pipe(background);
});

/** A button someone presses, and the name of the handle it starts work with. */
export type Pressed = { readonly n: number; readonly id: string; readonly handle: string };

/** Button `id` of message `n`, if it may be pressed. */
export const openButton = Effect.fnUntraced(function* (n: number, id: string) {
	const button = yield* (yield* Kickoff).button(n, id);
	if (button?.state === "open") return button;
	if (button?.usedBy != null)
		return yield* refusal("channels: a button that was pressed", {
			message: messages.message("alreadyPressed", button.usedBy.name),
		});
	return yield* expired;
});

const expired = Effect.fail(
	refusal("channels: a button that has expired", { message: messages.message("buttonExpired") }),
);

/** Why `pressed` is open no more: somebody was first. */
const notOpen = (pressed: Pressed | null) =>
	pressed === null ? expired : openButton(pressed.n, pressed.id).pipe(Effect.andThen(expired));

export const sessionGone = Effect.fail(
	refusal("channels: the session is gone", { message: messages.message("sessionGone") }),
);
const neverStarted = Effect.fail(
	refusal("channels: the work could not start", { message: messages.message("tryFromCard") }),
);

/** The session of thread `root`'s run, which is being made: who may send there is known only then. */
const made = Effect.fnUntraced(function* (root: number) {
	const kickoff = yield* Kickoff;
	const look = kickoff.run(root).pipe(Effect.repeat({ schedule: Schedule.spaced(100), until: isMade }));
	const run = yield* Effect.timeoutOption(look, ACCESS_MS);
	const now = Option.getOrNull(run);
	if (now?.standing === "could-not-start") return yield* neverStarted;
	if (now?.session == null)
		return yield* refusal("channels: still starting", { message: messages.message("stillStarting") });
	return now.session;
});

const isMade = (run: RunCard | null) => run === null || run.session !== null || run.standing !== "starting";

/** Stores `message`, which names `handle`, with the run it begins; answers its number. */
export const start = Effect.fnUntraced(function* (
	message: NewMessage,
	by: Person,
	handle: HandleId,
	stored: (n: number) => Effect.Effect<void>,
) {
	const kickoff = yield* Kickoff;
	const run = message.root === 0 ? null : yield* kickoff.run(message.root);
	if (run !== null) return yield* goOn(run, message, by, handle, stored);
	const ready = yield* kickoff.ready(handle, message.parts);
	// What they were shown is what they start.
	if (message.pressed !== null && message.pressed.handle !== ready.name)
		return yield* refusal("channels: the button's handle was renamed", {
			message: messages.message("handleChanged"),
		});
	return yield* Effect.gen(function* () {
		const n = yield* kickoff.begin({ ...message, parts: labelled(message.parts, ready) }, by, ready);
		// Two of the same at once: the other one makes the session.
		if (Predicate.isObject(n)) return n.sent;
		if (n === "no-thread")
			return yield* refusal(`channels: no thread ${message.root}`, { message: messages.message("threadGone") });
		if (n === "has-team")
			return yield* refusal("channels: a team's thread", { message: messages.message("teamThread") });
		if (n === "full") return yield* full(ready.cap);
		if (n === "pressed") return yield* notOpen(message.pressed);
		if (n === "has-run") {
			// Somebody else's message was first.
			const theirs = yield* kickoff.run(message.root);
			return yield* theirs === null ? full(ready.cap) : goOn(theirs, message, by, handle, stored);
		}
		yield* stored(n);
		yield* setOut(message.root === 0 ? n : message.root, n, null, ready, message.parts);
		return n;
	}).pipe(background);
});

/**
 * `parts` with the handle, and the project if the message had to name one, called by their names now: the page wrote the
 * labels, which the thread and the agent read.
 */
export const labelled = (
	parts: readonly SendPart[],
	{ handle, name, place, placeName }: Pick<Ready, "handle" | "name"> & Partial<Pick<Ready, "place" | "placeName">>,
): readonly SendPart[] =>
	parts.map((part) => {
		if (Predicate.isString(part)) return part;
		if (handlesIn([part])[0] === handle) return { ...part, label: name };
		return placeName == null || placesIn([part])[0] !== place ? part : { ...part, label: placeName };
	});

/** Tries the run of thread `root` again, for `by`. */
export const tryAgain = Effect.fnUntraced(function* (root: number, by: Author) {
	const kickoff = yield* Kickoff;
	const run = yield* kickoff.run(root);
	if (run?.standing !== "could-not-start") return yield* alreadyStarted;
	if (by.kind !== "person" || by.person !== run.startedBy.person)
		return yield* denial("channels: another person's run", {
			message: messages.message("notYoursToRetry", run.startedBy.name),
		});
	// Checked anew: their role, the handle and the models may have changed.
	const parts = yield* kickoff.words(run.startedWith);
	const ready = yield* kickoff.ready(run.handle.handle as HandleId, parts);
	yield* Effect.gen(function* () {
		const begun = yield* kickoff.beginAgain(root, ready.cap);
		if (begun === "full") return yield* full(ready.cap);
		if (begun === "not-waiting") return yield* alreadyStarted;
		yield* setOut(root, run.startedWith, run.session, ready, parts);
	}).pipe(background);
});

/**
 * Makes the session of a run that has begun and sends message `n` on its way to it. Whatever fails, the run ends up with
 * its message on its way, or as one that could not start.
 */
const setOut = Effect.fnUntraced(
	function* (root: number, n: number, session: SessionId | null, ready: Ready, parts: readonly SendPart[]) {
		const kickoff = yield* Kickoff;
		const its = session ?? (yield* kickoff.makeSession(sessionName(parts, ready.name), ready));
		// Before anything else can fail: a session no run knows would be nobody's.
		if (session === null) yield* kickoff.link(root, its);
		yield* kickoff.instruct(its, ready);
		yield* kickoff.queue(root, n);
	},
	(steps, root) =>
		steps.pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const failed = Option.getOrUndefined(Cause.findErrorOption(cause))?.cause ?? Cause.squash(cause);
					const refused = isChordError(failed, "forbidden") || isChordError(failed, "invalid");
					yield* reported("a run that could not start", notStarted(root, refused));
					// A refusal is an answer: the card has it.
					if (!refused)
						reportError(`channels: the start of the run of thread ${root}`, failed, BACKGROUND_CONTEXT);
				}),
			),
		),
);

/** Says of the run of thread `root` that it could not start, and why. */
const notStarted = Effect.fnUntraced(function* (root: number, refused: boolean) {
	const kickoff = yield* Kickoff;
	// Pi Roam refuses everything in an archived session, whoever asks. Failing to find out costs the reason alone.
	const archived = yield* Effect.gen(function* () {
		const session = refused ? (yield* kickoff.run(root))?.session : undefined;
		return session != null && (yield* kickoff.isArchived(session));
	}).pipe(Effect.orElseSucceed(() => false));
	yield* kickoff.couldNotStart(root, archived ? "archived" : refused ? "refused" : "interrupted");
});

const full = (cap: number) =>
	Effect.fail(refusal("channels: too many runs going", { message: messages.message("capReached", cap) }));

export const alreadyStarted = Effect.fail(
	refusal("channels: no run that could not start", { message: messages.message("alreadyStarted") }),
);

const NAME_MAX = 60;

/** What the session is called: the first line of what was said, without the handle. */
export function sessionName(parts: readonly SendPart[], handle: string): string {
	const words = parts
		.map((part) => (Predicate.isString(part) ? part : part.type === HandleMention.name ? "" : `@${part.label}`))
		.join("");
	const line =
		words
			.split("\n")
			.map((each) => each.replaceAll(/\s+/g, " "))
			// What the handle leaves behind it: "@builder, fix it", "ok @builder: go".
			.map((each) =>
				each
					.replace(/^[\s,:;.–-]+/, "")
					.replaceAll(/ ([,:;.])/g, "$1")
					.trim(),
			)
			.find((each) => each !== "") ?? "";
	return line === "" ? `@${handle}` : cut(line);
}

/** `line` as far as a session's name goes. */
export function cut(line: string): string {
	return line.length <= NAME_MAX ? line : `${line.slice(0, NAME_MAX - 1).trimEnd()}…`;
}
