// One operation runs within one store transaction. Only the manifest is watched; a discussion never rewrites evidence.
import { createHash } from "node:crypto";
import { type CallerKey, callerKeyOf, epochOf, type SessionId, type Static, uuidv7 } from "@earendil-works/pi-roam/v1";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { denial, refusal, RoamError } from "../../shared/roam.ts";
import { demo } from "./checkout.ts";
import { execute } from "./previews.ts";
import type {
	AddMark,
	Ask,
	MayAnswer,
	Freeze,
	Make,
	LiveInput,
	OpenThread,
	Pin,
	Reply,
	Resolve,
	Revise,
	Supply,
} from "./contract.ts";
import { messages } from "./messages.ts";
import type { Author, Capture, Manifest, Publication, Review } from "./model.ts";
import { validateDefinition, validateFocus, validatePublication } from "./planner.ts";
import type { en } from "./server-messages.ts";

export interface RequestKey {
	actor: CallerKey;
	request: string;
}
export interface SavedRequest extends RequestKey {
	capture: string;
	payload: string;
	id: string;
}
interface Invitation {
	session: SessionId;
	anchor: string;
	thread: string;
	comment: string;
	resolved: boolean;
	due: number;
}
type Read<A> = Effect.Effect<A, RoamError>;
export class Board extends Context.Service<
	Board,
	{
		now: number;
		invitation: (capture: string, question: string) => Read<Invitation | undefined>;
		invite: (capture: string, question: string, target: Invitation) => void;
		answered: (capture: string, question: string) => void;
		closed: (capture: string, thread: string, resolved: boolean) => void;
		deadline: (capture: string, due: number) => void;
		preview: (actor: CallerKey, id: string) => { snapshot: Capture; base: number; original?: string } | undefined;
		receiptSpace: (id: string) => Read<boolean>;
		manifest: Read<Manifest | undefined>;
		save: (manifest: Manifest) => void;
		capture: (id: string) => Read<Capture | null>;
		review: (id: string) => Read<Review | null>;
		insert: (capture: Capture, review: Review) => void;
		discuss: (id: string, review: Review) => void;
		remove: (id: string) => void;
		lookup: (key: RequestKey) => Read<SavedRequest | undefined>;
		remember: (request: SavedRequest) => void;
	}
>()("regolith.strata/Board") {}

const week = 7 * 24 * 60 * 60 * 1000;
const fail = (key: keyof typeof en, reason?: string) =>
	Effect.fail(refusal(`strata: ${reason ?? key}`, { message: messages.message(key) }));
const check = (reason: string | undefined) => (reason === undefined ? Effect.void : fail("invalidBoard", reason));
const expiry = (created: number) => epochOf(created + week);

/** Even if the timer hasn't run yet (e.g. after a restart), reads and writes see only surviving captures. */
export const live = Effect.gen(function* () {
	const board = yield* Board;
	const manifest = yield* board.manifest;
	if (!manifest) return undefined;
	const captures = manifest.captures.filter(({ id, expiresAt }) => {
		if (expiresAt === null || expiresAt > board.now) return true;
		board.remove(id);
		return false;
	});
	if (captures.length === manifest.captures.length) return manifest;
	const next = { ...manifest, captures, latest: captures.at(-1)?.id ?? null };
	board.save(next);
	return next;
});

export const readCapture = Effect.fnUntraced(function* (id: string) {
	const board = yield* Board;
	return (yield* live)?.captures.some((c) => c.id === id) ? yield* board.capture(id) : null;
});
export const readReview = Effect.fnUntraced(function* (id: string) {
	const board = yield* Board;
	return (yield* live)?.captures.some((c) => c.id === id) ? yield* board.review(id) : null;
});

/** Availability is a single metadata lookup. Never fetch the review, manifest, or evidence to answer it. */
export const mayAnswer = Effect.fnUntraced(function* (
	{ capture, anchor, thread, comment, question }: MayAnswer,
	session: SessionId,
) {
	const board = yield* Board;
	const target = yield* board.invitation(capture, question);
	return (
		!!target &&
		target.session === session &&
		target.anchor === anchor &&
		target.thread === thread &&
		(comment === undefined || target.comment === comment) &&
		!target.resolved &&
		target.due > board.now
	);
});

function fits(review: Review) {
	return (
		review.anchors.length <= 128 &&
		(review.questions?.length ?? 0) <= 128 &&
		review.threads.length <= 128 &&
		review.threads.reduce((sum, t) => sum + t.comments.length, 0) <= 512 &&
		// Reopening a thread (true → false) must still fit.
		Buffer.byteLength(JSON.stringify(review)) + review.threads.filter((t) => t.resolved).length <= 1024 * 1024
	);
}

/** Only the history row is watched; its time and revision are always the frozen version's. */
function insert(board: Board["Service"], manifest: Manifest, capture: Capture, review: Review) {
	const { id, createdAt, revision } = capture;
	const entry = { id, createdAt, revision, expiresAt: expiry(createdAt), reviewVersion: 0 };
	board.insert(capture, review);
	board.save({ ...manifest, latest: id, captures: [...manifest.captures, entry] });
}

const publish = Effect.fnUntraced(function* (
	manifest: Manifest,
	publication: Publication,
	author: Author | null,
	late: boolean,
) {
	const board = yield* Board;
	if (manifest.captures.length >= 16) return yield* fail("fullBoard");
	yield* check(validatePublication(publication));
	const { definition, marks = [] } = publication;
	if (marks.length && !author) return yield* fail("noAuthor");
	const frames =
		publication.frames ??
		(yield* Effect.try({ try: () => execute(definition, late), catch: (cause) => new RoamError({ cause }) }));
	if (!publication.frames) {
		// Check the source's answer as a standalone snapshot, including all initial selections.
		const { binding: _, ...snapshot } = definition;
		yield* check(validatePublication({ definition: snapshot, frames, marks }));
	}
	const id = uuidv7();
	const createdAt = epochOf(board.now);
	const review: Review = {
		anchors: marks.map((mark) => ({ ...mark, author: author!, id: uuidv7(), at: createdAt })),
		threads: [],
	};
	if (!fits(review)) return yield* fail("fullReview");
	insert(board, manifest, { id, createdAt, definition, revision: manifest.revision, frames }, review);
	return { id };
});

export const make = Effect.fnUntraced(function* ({ template, publication: input }: Make, author: Author | null) {
	if (template) {
		if (input) return yield* fail("invalidBoard", "Choose a template or a publication, not both.");
		yield* check(validatePublication({ definition: template }));
		const board = yield* Board;
		board.save({
			dashboard: true,
			definition: template,
			revision: 1,
			supplyGeneration: 0,
			latest: null,
			captures: [],
		});
		return null;
	}
	const publication = input ?? demo();
	yield* publish(
		{ definition: publication.definition, revision: 1, supplyGeneration: 0, latest: null, captures: [] },
		publication,
		input === undefined ? { kind: "example" } : author,
		false,
	);
	return null;
});
export const rerun = Effect.fnUntraced(function* (base: number) {
	const current = yield* live;
	if (!current || current.revision !== base) return yield* fail("staleRevision");
	if (!current.definition.binding) return yield* fail("noTemplate");
	return yield* publish(current, { definition: current.definition }, null, true);
});
export const revise = Effect.fnUntraced(function* ({ base, definition }: Static<typeof Revise>) {
	const board = yield* Board;
	const current = yield* live;
	if (!current) return yield* fail("unavailable");
	if (base !== current.revision) return { applied: false, revision: current.revision, definition: current.definition };
	yield* check(validateDefinition(definition));
	const revision = base + 1;
	board.save({ ...current, revision, definition });
	return { applied: true, revision, definition };
});
export const pin = Effect.fnUntraced(function* ({ capture, pinned }: Static<typeof Pin>) {
	const board = yield* Board;
	const current = yield* live;
	if (!current?.captures.some((c) => c.id === capture)) return yield* fail("unavailable");
	const data = yield* board.capture(capture);
	if (!data) return yield* fail("unavailable");
	const expiresAt = pinned ? null : expiry(data.createdAt);
	let captures = current.captures.map((c) => (c.id === capture ? { ...c, expiresAt } : c));
	if (expiresAt !== null && expiresAt <= board.now) {
		board.remove(capture);
		captures = captures.filter((c) => c.id !== capture);
	} else board.deadline(capture, expiresAt ?? Number.MAX_SAFE_INTEGER);
	board.save({ ...current, captures, latest: captures.at(-1)?.id ?? null });
	return null;
});

// A retry's object keys may have arrived in a different order.
function sorted(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sorted);
	if (!Predicate.isObject(value)) return value;
	return Object.fromEntries(
		Object.keys(value)
			.sort()
			.map((key) => [key, sorted(Reflect.get(value, key))]),
	);
}

const digest = (input: Post | Freeze | { supply: Supply }) =>
	createHash("sha256")
		.update(JSON.stringify(sorted(input)))
		.digest("hex");
/** A retry names the original write, even if another editor has since changed the recipe. The stamped
 * digest includes the submitted base, frames and marks, never the board as it happens to look on retry. */
export const supply = Effect.fnUntraced(function* (input: Supply, author: Author | null) {
	if (!author || author.kind === "example") return yield* fail("noAuthor");
	const board = yield* Board;
	const current = yield* live;
	if (!current) return yield* fail("unavailable");
	const { base, frames, marks, request } = input;
	const actor = callerKeyOf(author);
	const prior = yield* board.lookup({ actor, request });
	if (prior) {
		if (prior.payload !== digest({ supply: input })) return yield* fail("requestConflict");
		return { id: prior.id };
	}
	if (base !== current.revision) return yield* fail("staleRevision");
	if (current.definition.binding) return yield* fail("invalidBoard", "Only an unbound board accepts supplied frames.");
	// Expiry purges the receipt itself. An old call without a receipt must never republish its
	// frames, even when no one edited the definition and every capture is gone.
	if (input.supplyGeneration !== current.supplyGeneration) return yield* fail("staleSupply");
	const receipt = yield* publish(
		{ ...current, supplyGeneration: current.supplyGeneration + 1 },
		{ definition: current.definition, frames, ...(marks ? { marks } : {}) },
		author,
		false,
	);
	board.remember({ actor, request, payload: digest({ supply: input }), capture: receipt.id, id: receipt.id });
	return receipt;
});

type Post = Ask | Static<typeof AddMark> | Static<typeof OpenThread> | Static<typeof Reply>;
const discussion = Effect.fnUntraced(function* (id: string) {
	const board = yield* Board;
	const current = yield* live;
	const entry = current?.captures.find((c) => c.id === id);
	if (!current || !entry) return yield* fail("unavailable");
	const review = yield* board.review(id);
	if (!review) return yield* fail("unavailable");
	return {
		review,
		due: entry.expiresAt ?? Number.MAX_SAFE_INTEGER,
		save: (next: Review) => {
			board.discuss(id, next);
			board.save({
				...current,
				captures: current.captures.map((c) => (c.id === id ? { ...c, reviewVersion: c.reviewVersion + 1 } : c)),
			});
		},
	};
});

export const post = Effect.fnUntraced(function* (input: Post, author: Author | null) {
	if (!author || author.kind === "example") return yield* fail("noAuthor");
	const board = yield* Board;
	const { capture, request } = input;
	const { review, save, due } = yield* discussion(capture);
	const actor = callerKeyOf(author);
	const previous = yield* board.lookup({ request, actor });
	const payload = digest(input);
	if (previous) {
		if (previous.payload !== payload) return yield* fail("requestConflict");
		return { id: previous.id };
	}
	const id = uuidv7();
	const at = epochOf(board.now);
	const hasAnchor = (key: string) => review.anchors.some((a) => a.id === key);
	let next: Review;
	if ("mark" in input) {
		const data = yield* board.capture(capture);
		if (!data) return yield* fail("unavailable");
		yield* check(validateFocus(input.mark.focus, data.definition, data.frames));
		next = { ...review, anchors: [...review.anchors, { ...input.mark, id, at, author }] };
	} else if ("anchor" in input) {
		if (!hasAnchor(input.anchor)) return yield* fail("noTarget");
		const first = { id: uuidv7(), at, author, text: input.text, citations: [] };
		next = {
			...review,
			threads: [...review.threads, { id, anchor: input.anchor, resolved: false, comments: [first] }],
		};
	} else if ("session" in input) {
		if (author.kind !== "person")
			return yield* denial("strata: only people may ask", { message: messages.message("cannotAsk") });
		const thread = review.threads.find((t) => t.id === input.thread);
		const comment = input.comment ?? thread?.comments.at(-1)?.id;
		if (!thread || !comment || !thread.comments.some((c) => c.id === comment)) return yield* fail("noTarget");
		if (thread.resolved) return yield* fail("closedThread");
		const question = {
			id,
			author,
			at,
			session: input.session,
			thread: thread.id,
			comment,
			...(input.refresh ? { refresh: true } : {}),
		};
		board.invite(capture, id, {
			session: input.session,
			anchor: thread.anchor,
			thread: thread.id,
			comment,
			resolved: false,
			due,
		});
		next = { ...review, questions: [...(review.questions ?? []), question] };
	} else {
		const thread = review.threads.find((t) => t.id === input.thread);
		const citations = input.citations ?? [];
		if (!thread || !citations.every(hasAnchor)) return yield* fail("noTarget");
		if (thread.resolved) return yield* fail("closedThread");
		const comment = { id, author, at, text: input.text, citations };
		let updated = review;
		if (input.question !== undefined) {
			const question = review.questions?.find((q) => q.id === input.question);
			if (
				!question ||
				question.thread !== thread.id ||
				question.answer !== undefined ||
				author.kind !== "agent" ||
				author.session !== question.session
			)
				return yield* denial("strata: cannot answer this question", { message: messages.message("cannotAnswer") });
			board.answered(capture, question.id);
			updated = { ...review, questions: review.questions!.map((q) => (q === question ? { ...q, answer: id } : q)) };
		}
		next = {
			...updated,
			threads: review.threads.map((t) => (t === thread ? { ...t, comments: [...t.comments, comment] } : t)),
		};
	}
	if (!fits(next)) return yield* fail("fullReview");
	board.remember({ actor, request, capture, id, payload });
	save(next);
	return { id };
});
export const resolve = Effect.fnUntraced(function* ({ capture, thread, resolved }: Static<typeof Resolve>) {
	const { review, save } = yield* discussion(capture);
	const target = review.threads.find((t) => t.id === thread);
	if (!target) return yield* fail("noTarget");
	if (target.resolved !== resolved) {
		const board = yield* Board;
		board.closed(capture, thread, resolved);
		save({ ...review, threads: review.threads.map((t) => (t === target ? { ...t, resolved } : t)) });
	}
	return null;
});

/** Resolve from stored definitions only. `original` repeats its recipe even after a board edit. */
export const planRead = Effect.fnUntraced(function* ({ base, original, window, service, region }: LiveInput) {
	const board = yield* Board;
	const current = yield* live;
	if (!current || current.revision !== base) return yield* fail("staleRevision");
	let { definition, revision } = current;
	if (original !== undefined) {
		if (window || service || region) return yield* fail("invalidBoard", "An original capture cannot have overrides.");
		if (!current.captures.some((c) => c.id === original)) return yield* fail("unavailable");
		const frozen = yield* board.capture(original);
		if (!frozen) return yield* fail("unavailable");
		definition = frozen.definition;
		revision = frozen.revision;
	} else {
		const { scope } = definition;
		const end = Math.floor(board.now / scope.stepMs) * scope.stepMs;
		const duration = scope.window.to - scope.window.from;
		definition = {
			...definition,
			scope: {
				...scope,
				service: service ?? scope.service,
				region: region ?? scope.region,
				window: window ? { from: window.from, to: window.to } : { from: epochOf(end - duration), to: epochOf(end) },
			},
		};
	}
	if (!definition.binding) return yield* fail("noTemplate");
	yield* check(validatePublication({ definition }));
	return { now: board.now, revision, definition };
});

/** Preview and frozen evidence share the same id. Never re-execute, even on a cache miss. A successful retry
 * survives eviction and restart; a new operation still needs its caller's live preview. */
export const freeze = Effect.fnUntraced(function* (input: Freeze, author: Author | null) {
	if (!author || author.kind === "example") return yield* fail("noAuthor");
	const board = yield* Board;
	const current = yield* live;
	if (!current) return yield* fail("unavailable");
	const { id, mark, request } = input;
	const actor = callerKeyOf(author);
	const payload = digest(input);
	const prior = yield* board.lookup({ actor, request });
	if (prior) {
		if (prior.payload !== payload) return yield* fail("requestConflict");
		if (!current.captures.some((c) => c.id === id)) return yield* fail("unavailable");
		return mark ? { id, anchor: prior.id } : { id };
	}
	const preview = board.preview(actor, id);
	if (!preview) return yield* fail("previewGone");
	if (preview.base !== current.revision) return yield* fail("staleRevision");
	if (preview.original && !current.captures.some((c) => c.id === preview.original)) return yield* fail("unavailable");
	const { snapshot } = preview;
	const existing = current.captures.some((c) => c.id === id);
	if (!existing && current.captures.length >= 16) return yield* fail("fullBoard");
	// A mark always consumes a bounded anchor slot. Bound plain save retries with fresh keys as well.
	if (!mark && existing && !(yield* board.receiptSpace(id))) return yield* fail("fullReview");
	const fresh: Review = { anchors: [], threads: [] };
	const anchor = mark ? uuidv7() : undefined;
	if (mark && anchor) {
		yield* check(validateFocus(mark.focus, snapshot.definition, snapshot.frames));
		const added = { ...mark, id: anchor, at: epochOf(board.now), author };
		if (existing) {
			const { review, save } = yield* discussion(id);
			const next = { ...review, anchors: [...review.anchors, added] };
			if (!fits(next)) return yield* fail("fullReview");
			save(next);
		} else fresh.anchors.push(added);
	}
	if (!existing) {
		if (!fits(fresh)) return yield* fail("fullReview");
		insert(board, current, snapshot, fresh);
	}
	board.remember({ actor, request, capture: id, id: anchor ?? id, payload });
	return anchor ? { id, anchor } : { id };
});

/** An independently confirmed projection, not a supply against the board definition or a live preview. */
export const appendOnce = Effect.fnUntraced(function* (snapshot: Capture) {
	const board = yield* Board;
	const current = yield* live;
	if (!current || current.revision !== snapshot.revision) return yield* fail("staleRevision");
	if (current.captures.length >= 16) return yield* fail("fullBoard");
	yield* check(validatePublication({ definition: snapshot.definition, frames: snapshot.frames }));
	const id = uuidv7();
	insert(board, current, { ...snapshot, id }, { anchors: [], threads: [] });
	return { id };
});
