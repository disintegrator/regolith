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
import { EvidenceMention, type EvidenceSubject } from "./mention.ts";
import { Key } from "./model.ts";
import { validatePublication } from "./planner.ts";
import { inspectPage, threadPage, untrusted } from "./worker-pages.ts";

type Worker = Ctx<PiRoamPrincipal>;
type Reader = WithTicks<typeof BoardKind.contract, ["read"]>;
type Place = SessionObjects["here"];
class Boards extends Context.Service<
	Boards,
	{
		open: (id: BoardId) => Effect.Effect<Reader, RoamError>;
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
		open: (id) => fromRoam(() => getThingWith(BoardKind, id, "read", ctx)),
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

export const readThread = Effect.fnUntraced(function* (board: BoardId, capture: string, thread: string, cursor = 0) {
	const boards = yield* Boards;
	const reader = yield* boards.open(board);
	const review = yield* fromRoam((ctx) => reader.review({ capture }, ctx));
	const discussion = review?.threads.find((t) => t.id === thread);
	if (!discussion) return yield* unavailable();
	return threadPage(discussion, cursor);
});

const readable = Effect.fnUntraced(function* (board: BoardId) {
	const boards = yield* Boards;
	return yield* boards.open(board).pipe(
		Effect.catchIf(
			(error) => isChordError(error.cause, "forbidden"),
			() => Effect.undefined,
		),
	);
});

// No raw text from the board, including the question. Fetching a discussion and posting an answer are separate,
// deliberate calls. Reject a thread paired with another anchor, even if both exist on this capture.
const expand = Effect.fnUntraced(function* (
	{ board, capture, anchor, thread }: EvidenceSubject,
	budget: Budget,
): Effect.fn.Return<Expanded, RoamError, Boards> {
	const reader = yield* readable(board);
	if (!reader) return { kind: "unavailable" };
	const review = yield* fromRoam((ctx) => reader.review({ capture }, ctx));
	const mark = review?.anchors.find((a) => a.id === anchor);
	const question = review?.threads.find((t) => t.id === thread && t.anchor === anchor);
	if (!mark || (thread !== undefined && !question)) return { kind: "unavailable" };
	const { interval, span, series, rows } = mark.focus.selection;
	const summary = [
		interval && `[${interval.from},${interval.to}) UTC ms`,
		span && "one span",
		series && "one series",
		rows && `log rows: ${rows.length}`,
		question && `${question.resolved ? "resolved" : "open"} thread, comments: ${question.comments.length}`,
	]
		.filter(Boolean)
		.join(", ");
	const text =
		`Frozen Strata evidence ${summary}. ${agentTool(BoardKind.name, "inspect")} reads the selection.` +
		(question ? ` Read this question with ${agentTool(BoardKind.name, "thread")}; use reply only if asked.` : "") +
		` ${untrusted}`;
	if (budget.lines < 1 || new TextEncoder().encode(text).length > budget.bytes)
		return { kind: "expanded", attributes: [], content: [], cut: "Use Strata inspect for evidence." };
	return { kind: "expanded", attributes: [], content: [{ type: "text", text }] };
});

export function registerExpander(self: FacetSelf): void {
	mentionExpander(self, EvidenceMention, {
		ids: ({ board, capture, anchor, thread }) => [
			["board", board],
			["capture", capture],
			["anchor", anchor],
			...(thread === undefined ? [] : [["thread", thread] as const]),
		],
		available: async ({ board }, _at, ctx) =>
			(await asWorker(ctx, readable(board))) ? { kind: "readable" } : { kind: "unavailable" },
		expand: (subject, _at, budget, ctx) => asWorker(ctx, expand(subject, budget)),
	});
}
