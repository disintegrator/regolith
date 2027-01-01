// All references live for one Chord call. A check in the composer's session grants nothing on a later send.
import {
	agentTool,
	type Ctx,
	type FacetSelf,
	isChordError,
	nul,
	obj,
	oneOf,
	type Static,
	type SessionId,
	union,
	type PiRoamPrincipal,
	type WithTicks,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { getThingWith, makeAsAgents, type SessionObjects } from "@earendil-works/pi-roam/v1/worker/harness";
import { type Budget, type Expanded, mentionExpander } from "@earendil-works/pi-roam/v1/worker/mentions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { fromRoam, refusal, type RoamError, runRoam } from "../../shared/roam.ts";
import { demo } from "./checkout.ts";
import { BoardId, BoardKind, type Make } from "./contract.ts";
import { EvidenceMention, type EvidenceSubject, selectionSummary } from "./mention.ts";
import { Key } from "./model.ts";
import { validatePublication } from "./planner.ts";
import { inspectPage, threadPage, untrusted } from "./worker-pages.ts";

type Worker = Ctx<PiRoamPrincipal>;
type Reader = WithTicks<typeof BoardKind.contract, ["read"]>;
type Discuss = WithTicks<typeof BoardKind.contract, ["discuss"]>;
type Place = SessionObjects["here"];
class Boards extends Context.Service<
	Boards,
	{
		session: SessionId | undefined;
		open: (id: BoardId) => Effect.Effect<Reader, RoamError>;
		discuss: (id: BoardId) => Effect.Effect<Discuss, RoamError>;
		make: (
			here: Place,
			workspace: WorkspaceId | undefined,
			name: string,
			input: Make,
		) => Effect.Effect<BoardId, RoamError>;
	}
>()("regolith.strata/WorkerBoards") {}

export function asWorker<A>(ctx: Worker, program: Effect.Effect<A, RoamError, Boards>): Promise<A> {
	const boards = Boards.of({
		session: ctx.principal?.kind === "worker" ? ctx.principal.session : undefined,
		open: (id) => fromRoam(() => getThingWith(BoardKind, id, "read", ctx)),
		discuss: (id) => fromRoam(() => getThingWith(BoardKind, id, "discuss", ctx)),
		make: (here, workspace, name, input) =>
			fromRoam(() => makeAsAgents(here, workspace, BoardKind, { name, input }, ctx)),
	});
	return runRoam(Effect.provideService(program, Boards, boards), ctx);
}

export const Published = union([
	obj({ board: BoardId, capture: Key }),
	obj({ board: BoardId, capture: nul(), state: oneOf("template", "unreadable") }),
]);
export const publish = Effect.fnUntraced(function* (
	here: Place,
	workspace: WorkspaceId | undefined,
	name: string,
	{ template, publication }: Make,
): Effect.fn.Return<Static<typeof Published>, RoamError, Boards> {
	if (template && publication) return yield* refusal("Choose either a template or a publication, never both.");
	const plan = template ? { definition: template } : (publication ?? demo());
	const reason = validatePublication(plan);
	if (reason !== undefined) return yield* refusal(reason);
	const boards = yield* Boards;
	const board = yield* boards.make(here, workspace, name, template ? { template } : { publication: plan });
	if (template) return { board, capture: null, state: "template" };
	// The make already committed. Preserve its receipt even if the role changes before the read; never retry a make.
	const capture = yield* boards.open(board).pipe(
		Effect.map((ref) => ref.manifest.value.captures[0]?.id ?? null),
		Effect.orElseSucceed(() => null),
	);
	return capture === null ? { board, capture, state: "unreadable" } : { board, capture };
});

const unavailable = () => refusal("Strata: that capture, anchor or thread isn't available. Check the IDs and expiry.");
export const inspect = Effect.fnUntraced(function* (
	board: BoardId,
	capture?: string,
	anchor?: string,
	cursor?: number,
) {
	const boards = yield* Boards;
	const reader = yield* boards.open(board);
	if (capture === undefined) {
		if (anchor !== undefined || cursor !== undefined)
			return yield* refusal("Provide a capture for an anchor or cursor.");
		return { kind: "board", warning: untrusted, manifest: reader.manifest.value } as const;
	}
	const review = yield* fromRoam((ctx) => reader.review({ capture }, ctx));
	const mark = review?.anchors.find((a) => a.id === anchor);
	if (!review || (anchor !== undefined && !mark)) return yield* unavailable();
	const data = yield* fromRoam((ctx) => reader.capture({ capture }, ctx));
	if (!data) return yield* unavailable();
	return inspectPage(data, review, cursor ?? 0, mark);
});

export const readThread = Effect.fnUntraced(function* (
	board: BoardId,
	capture: string,
	thread: string,
	cursor = 0,
	question?: string,
) {
	const boards = yield* Boards;
	const reader = yield* question ? boards.discuss(board) : boards.open(board);
	const review = yield* fromRoam((ctx) => reader.review({ capture }, ctx));
	const discussion = review?.threads.find((t) => t.id === thread);
	if (!discussion) return yield* unavailable();
	if (!question) return threadPage(discussion, cursor);
	// A follow-up can arrive after the invitation. Never interpret a different comment as the requested question.
	const invitation = review?.questions?.find(
		(q) => q.id === question && q.thread === thread && q.session === boards.session,
	);
	const comment = discussion.comments.find((c) => c.id === invitation?.comment);
	if (!invitation || !comment || cursor) return yield* unavailable();
	return {
		...threadPage({ ...discussion, comments: [comment] }, 0),
		question: invitation.id,
		refresh: !!invitation.refresh,
		answered: !!invitation.answer,
	};
});

function unlessForbidden<A>(request: Effect.Effect<A, RoamError>) {
	return request.pipe(
		Effect.catchIf(
			(error) => isChordError(error.cause, "forbidden"),
			() => Effect.undefined,
		),
	);
}

// An invitation carries IDs but never the question itself. Reject mixed or forged references and enforce the
// recipient again even if another session can read this same board. A forwarded chip cannot redirect a request.
const evidence = Effect.fnUntraced(function* ({ board, capture, anchor, thread, comment, question }: EvidenceSubject) {
	const boards = yield* Boards;
	const reader = yield* unlessForbidden<Reader>(question ? boards.discuss(board) : boards.open(board));
	if (!reader) return;
	const review = yield* fromRoam((ctx) => reader.review({ capture }, ctx));
	const mark = review?.anchors.find((a) => a.id === anchor);
	const discussion = review?.threads.find((t) => t.id === thread && t.anchor === anchor);
	if (!mark || (thread && !discussion) || (comment && !discussion?.comments.some((c) => c.id === comment))) return;
	if (!question) return { mark, discussion, detail: "" };
	const q = review?.questions?.find(
		(q) =>
			q.id === question &&
			q.thread === thread &&
			q.session === boards.session &&
			(!comment || q.comment === comment),
	);
	if (!q || !discussion || discussion.resolved || q.answer || !discussion.comments.some((c) => c.id === q.comment))
		return;
	return {
		mark,
		discussion,
		detail: q.refresh ? " Requested snapshot refresh; no source access." : " Requested answer.",
	};
});

// Ordinary composer checks only need a board tick. Invitations must still be actionable on the last check
// before submission, including on a retry after a lost receipt. Expansion independently checks again.
const available = Effect.fnUntraced(function* ({
	board,
	capture,
	anchor,
	thread,
	comment,
	question,
	probeFor,
}: EvidenceSubject) {
	const boards = yield* Boards;
	if (probeFor) {
		if (probeFor !== boards.session || question || thread || comment) return false;
		return !!(yield* unlessForbidden(boards.discuss(board)));
	}
	if (!question) return !!(yield* unlessForbidden(boards.open(board)));
	if (!thread) return false;
	const recipient = yield* unlessForbidden(boards.discuss(board));
	if (!recipient) return false;
	// This returns only a permission decision; never fetch review text during a composer check.
	return yield* fromRoam((ctx) =>
		recipient.mayAnswer({ capture, anchor, thread, question, ...(comment && { comment }) }, ctx),
	);
});

const expand = Effect.fnUntraced(function* (
	subject: EvidenceSubject,
	budget: Budget,
): Effect.fn.Return<Expanded, RoamError, Boards> {
	if (subject.probeFor) return { kind: "unavailable" };
	const checked = yield* evidence(subject);
	if (!checked) return { kind: "unavailable" };
	const { mark, discussion, detail } = checked;
	const text =
		`Frozen Strata evidence: ${selectionSummary(mark.focus.selection)}.${detail} ${agentTool(BoardKind.name, "inspect")} reads the selection.` +
		(discussion ? ` ${agentTool(BoardKind.name, "thread")} reads the discussion.` : "") +
		` ${untrusted}`;
	if (budget.lines < 1 || new TextEncoder().encode(text).length > budget.bytes)
		return { kind: "expanded", attributes: [], content: [], cut: "Use Strata inspect for evidence." };
	return { kind: "expanded", attributes: [], content: [{ type: "text", text }] };
});

export function registerExpander(self: FacetSelf): void {
	mentionExpander(self, EvidenceMention, {
		ids: ({ board, capture, anchor, thread, comment, question }) => [
			["board", board],
			["capture", capture],
			["anchor", anchor],
			...(thread ? [["thread", thread] as const] : []),
			...(comment ? [["comment", comment] as const] : []),
			...(question ? [["question", question] as const] : []),
		],
		available: async (subject, _at, ctx) =>
			(await asWorker(ctx, available(subject))) ? { kind: "readable" } : { kind: "unavailable" },
		expand: (subject, _at, budget, ctx) => asWorker(ctx, expand(subject, budget)),
	});
}
