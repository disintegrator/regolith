// One operation runs within one store transaction. Only the manifest is watched; a discussion never rewrites evidence.
import { createHash } from "node:crypto";
import { type CallerKey, callerKeyOf, epochOf, type Static, uuidv7 } from "@earendil-works/pi-roam/v1";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { refusal, type RoamError } from "../../shared/roam.ts";
import { checkout, demo } from "./checkout.ts";
import type { AddMark, OpenThread, Pin, Reply, Resolve, Revise } from "./contract.ts";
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
type Read<A> = Effect.Effect<A, RoamError>;
export class Board extends Context.Service<
	Board,
	{
		now: number;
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

function fits(review: Review) {
	return (
		review.anchors.length <= 128 &&
		review.threads.length <= 128 &&
		review.threads.reduce((sum, t) => sum + t.comments.length, 0) <= 512 &&
		// Reopening a thread (true → false) must still fit.
		Buffer.byteLength(JSON.stringify(review)) + review.threads.filter((t) => t.resolved).length <= 1024 * 1024
	);
}

const freeze = Effect.fnUntraced(function* (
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
	const frames = publication.frames ?? checkout(definition, late);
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
	board.insert({ id, createdAt, definition, revision: manifest.revision, frames }, review);
	board.save({
		...manifest,
		latest: id,
		captures: [...manifest.captures, { id, expiresAt: expiry(createdAt), reviewVersion: 0 }],
	});
	return { id };
});

export const make = Effect.fnUntraced(function* (input: Publication | undefined, author: Author | null) {
	const publication = input ?? demo();
	yield* freeze(
		{ definition: publication.definition, revision: 1, latest: null, captures: [] },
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
	return yield* freeze(current, { definition: current.definition }, null, true);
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
	}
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

const digest = (input: Post) =>
	createHash("sha256")
		.update(JSON.stringify(sorted(input)))
		.digest("hex");
type Post = Static<typeof AddMark> | Static<typeof OpenThread> | Static<typeof Reply>;
const discussion = Effect.fnUntraced(function* (id: string) {
	const board = yield* Board;
	const current = yield* live;
	if (!current?.captures.some((c) => c.id === id)) return yield* fail("unavailable");
	const review = yield* board.review(id);
	if (!review) return yield* fail("unavailable");
	return {
		review,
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
	const { review, save } = yield* discussion(capture);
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
	} else {
		const thread = review.threads.find((t) => t.id === input.thread);
		const citations = input.citations ?? [];
		if (!thread || !citations.every(hasAnchor)) return yield* fail("noTarget");
		const comment = { id, author, at, text: input.text, citations };
		next = {
			...review,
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
	if (target.resolved !== resolved)
		save({ ...review, threads: review.threads.map((t) => (t === target ? { ...t, resolved } : t)) });
	return null;
});
