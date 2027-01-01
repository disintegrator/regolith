import {
	and,
	CallerKey,
	bool,
	SessionId,
	type Context,
	eq,
	type FacetHost,
	int,
	json,
	method,
	nullable,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { fromRoam, type RoamError, runRoam } from "../../shared/roam.ts";
import { valuesOf } from "../../shared/watching.ts";
import type { Once } from "./once.ts";
import { Previews } from "./previews.ts";
import {
	Board,
	appendOnce,
	type SavedRequest,
	freeze,
	planRead,
	live,
	make,
	pin,
	post,
	mayAnswer,
	readCapture,
	readReview,
	supply,
	rerun,
	resolve,
	revise,
} from "./operations.ts";
import {
	Ask,
	MayAnswer,
	BoardId,
	Freeze,
	Frozen,
	Make,
	Poll,
	LiveInput,
	AddMark,
	OnCapture,
	OpenThread,
	Pin,
	Receipt,
	Reply,
	Resolve,
	Revise,
	Supply,
	Revision,
} from "./contract.ts";
import { Author, Capture, Manifest, Review } from "./model.ts";
import { strataPlugin } from "./plugin.ts";

const Records = strataPlugin.table("boards", {
	version: 1,
	columns: { board: BoardId, manifest: json(Manifest, { version: 1 }), due: int() },
	key: ["board"],
	indexes: { by_due: ["due", "board"] },
});
const at = { board: BoardId, capture: str() };
const Evidence = strataPlugin.table("evidence", {
	version: 1,
	columns: { ...at, data: json(Capture, { version: 1 }) },
	key: ["board", "capture"],
});
const Discussions = strataPlugin.table("discussions", {
	version: 1,
	columns: { ...at, review: json(Review, { version: 1 }) },
	key: ["board", "capture"],
});
// Only unanswered invitations. This index contains no text or evidence and shares the review transaction.
const Invitations = strataPlugin.table("invitations", {
	version: 1,
	columns: {
		...at,
		question: str(),
		session: str<SessionId>(),
		anchor: str(),
		thread: str(),
		comment: str(),
		resolved: bool(),
		due: int(),
	},
	key: ["board", "capture", "question"],
});
const Receipts = strataPlugin.table("receipts", {
	version: 1,
	columns: { ...at, actor: CallerKey, request: str(), payload: str(), id: str() },
	key: ["board", "actor", "request"],
	indexes: { by_capture: ["board", "capture"] },
});
const which = obj({ board: BoardId });
export const Store = strataPlugin.local("store", {
	version: 2,
	params: {},
	members: {
		manifests: queries(Manifest, { one: which }),
		deadlines: queries(obj({ board: BoardId, due: int() }), { next: obj({}) }),
		sweep: method(which),
		revision: method(which, int()),
		appendOnce: method(obj({ board: BoardId, id: str() }), Receipt),
		clear: method(which),
		make: method(obj({ board: BoardId, input: Make, author: nullable(Author) })),
		poll: method(obj({ board: BoardId, input: LiveInput, actor: CallerKey }), Poll),
		freeze: method(obj({ board: BoardId, input: Freeze, author: nullable(Author) }), Frozen),
		capture: method(obj({ board: BoardId, input: OnCapture }), nullable(Capture)),
		review: method(obj({ board: BoardId, input: OnCapture }), nullable(Review)),
		mayAnswer: method(obj({ board: BoardId, input: MayAnswer, session: SessionId }), bool()),
		post: method(
			obj({ board: BoardId, input: union([AddMark, OpenThread, Reply, Ask]), author: nullable(Author) }),
			Receipt,
		),
		resolve: method(obj({ board: BoardId, input: Resolve })),
		pin: method(obj({ board: BoardId, input: Pin })),
		revise: method(obj({ board: BoardId, input: Revise }), Revision),
		supply: method(obj({ board: BoardId, input: Supply, author: nullable(Author) }), Receipt),
		rerun: method(obj({ board: BoardId, base: int() }), Receipt),
	},
});

const Reaper = strataPlugin.local("reaper", { version: 1, params: {}, members: {} });
const never = Number.MAX_SAFE_INTEGER;

export function serveStore(
	host: FacetHost<PiRoamPrincipal>,
	clock: Effect.Effect<number>,
	once: Once,
	pilot: Pick<Once, "clear">,
) {
	host.serve(Store, (_params, self) => {
		const previews = new Previews();
		const records = self.table(Records),
			evidence = self.table(Evidence),
			discussions = self.table(Discussions),
			receipts = self.table(Receipts),
			invitations = self.table(Invitations);
		function run<A>(board: BoardId, action: Effect.Effect<A, RoamError, Board>, ctx: Context, guard?: () => void) {
			return self.tx(
				(tx) =>
					runRoam(
						Effect.flatMap(clock, (now) => {
							if (guard)
								tx.check(() => {
									ctx.abortSignal?.throwIfAborted();
									guard();
								});
							// Chord forbids reads after a bulk delete. Hide expired receipts from this operation,
							// then purge them before writing a replacement with the same principal/request key.
							const expired = new Set<string>();
							const pending: SavedRequest[] = [];
							const store = Board.of({
								now,
								invitation: (capture, question) =>
									fromRoam(() => tx.get(invitations, { board, capture, question })),
								invite: (capture, question, target) =>
									tx.put(invitations, { board, capture, question, ...target }),
								answered: (capture, question) => tx.delete(invitations, { board, capture, question }),
								closed: (capture, thread, resolved) =>
									tx.updateWhere(
										invitations,
										(r) => and(eq(r.board, board), eq(r.capture, capture), eq(r.thread, thread)),
										{ resolved },
									),
								deadline: (capture, due) =>
									tx.updateWhere(invitations, (r) => and(eq(r.board, board), eq(r.capture, capture)), { due }),
								preview: (actor, id) => previews.lookup(board, actor, id, now),
								receiptSpace: (capture) =>
									fromRoam(
										async () =>
											(
												await tx.page(
													receipts,
													query(Receipts).where((r) => and(eq(r.board, board), eq(r.capture, capture))),
													128,
												)
											).items.length < 128,
									),
								manifest: fromRoam(async () => (await tx.get(records, { board }))?.manifest),
								save: (manifest) =>
									tx.put(records, {
										board,
										manifest,
										due: Math.min(never, ...manifest.captures.map((c) => c.expiresAt ?? never)),
									}),
								capture: (capture) =>
									fromRoam(async () => (await tx.get(evidence, { board, capture }))?.data ?? null),
								review: (capture) =>
									fromRoam(async () => (await tx.get(discussions, { board, capture }))?.review ?? null),
								insert: (data, review) => {
									tx.put(evidence, { board, capture: data.id, data });
									tx.put(discussions, { board, capture: data.id, review });
								},
								discuss: (capture, review) => tx.update(discussions, { board, capture }, { review }),
								remove: (capture) => {
									tx.delete(evidence, { board, capture });
									tx.delete(discussions, { board, capture });
									tx.deleteWhere(invitations, (r) => and(eq(r.board, board), eq(r.capture, capture)));
									expired.add(capture);
								},
								lookup: (key) =>
									fromRoam(async () => {
										const receipt = await tx.get(receipts, { board, ...key });
										return receipt && expired.has(receipt.capture) ? undefined : receipt;
									}),
								remember: (receipt) => pending.push(receipt),
							});
							return Effect.map(Effect.provideService(action, Board, store), (result) => {
								for (const capture of expired)
									tx.deleteWhere(receipts, (r) => and(eq(r.board, board), eq(r.capture, capture)));
								for (const receipt of pending) tx.put(receipts, { board, ...receipt });
								return result;
							});
						}),
						ctx,
					),
				ctx,
			);
		}
		return {
			manifests: self.queries(
				records,
				{ map: ({ manifest }) => manifest, reads: ["manifest"] },
				{ one: ({ board }: { board: BoardId }) => query(Records).where((r) => eq(r.board, board)) },
			),
			deadlines: self.queries(
				records,
				{ map: ({ board, due }) => ({ board, due }), reads: ["board", "due"] },
				{ next: (_args: Record<string, never>) => query(Records).orderBy((r) => r.due, "asc") },
			),
			revision: ({ board }, ctx) =>
				run(
					board,
					Effect.gen(function* () {
						return (yield* (yield* Board).manifest)?.revision ?? 0;
					}),
					ctx,
				),
			appendOnce: ({ board, id }, ctx) => {
				const { snapshot, check } = once.committing(board, id);
				return run(board, appendOnce(snapshot), ctx, check);
			},
			sweep: ({ board }, ctx) => run(board, Effect.as(live, null), ctx),
			clear: ({ board }, ctx) =>
				self.tx(async (tx) => {
					once.clear(board);
					pilot.clear(board);
					previews.clear(board);
					tx.delete(records, { board });
					tx.deleteWhere(evidence, (r) => eq(r.board, board));
					tx.deleteWhere(discussions, (r) => eq(r.board, board));
					tx.deleteWhere(receipts, (r) => eq(r.board, board));
					tx.deleteWhere(invitations, (r) => eq(r.board, board));
					return null;
				}, ctx),
			make: ({ board, input, author }, ctx) => run(board, make(input, author), ctx),
			freeze: ({ board, input, author }, ctx) => run(board, freeze(input, author), ctx),
			poll: async ({ board, input, actor }, ctx) => {
				// Leave the storage transaction before waiting for a shared read.
				const { now, ...plan } = await run(board, planRead(input), ctx);
				const snapshot = await previews.read(
					{ ...plan, board, actor, base: input.base, original: input.original },
					now,
					ctx.abortSignal,
				);
				return { id: snapshot.id, snapshot: snapshot.id === input.known ? null : snapshot };
			},
			capture: ({ board, input }, ctx) => run(board, readCapture(input.capture), ctx),
			review: ({ board, input }, ctx) => run(board, readReview(input.capture), ctx),
			mayAnswer: ({ board, input, session }, ctx) => run(board, mayAnswer(input, session), ctx),
			post: ({ board, input, author }, ctx) => run(board, post(input, author), ctx),
			resolve: ({ board, input }, ctx) => run(board, resolve(input), ctx),
			pin: ({ board, input }, ctx) => run(board, pin(input), ctx),
			revise: ({ board, input }, ctx) => run(board, revise(input), ctx),
			supply: ({ board, input, author }, ctx) => run(board, supply(input, author), ctx),
			rerun: ({ board, base }, ctx) => run(board, rerun(base), ctx),
		};
	});
	// A single host-lifetime alarm, including boards nobody has open. A pin or deletion can move it.
	host.serve(Reaper, (_params, self) => {
		const store = self.get(Store, {});
		const next = self.liveQuery(store.deadlines.next, {}, { first: 1 });
		self.onLive((ctx) =>
			runRoam(
				valuesOf(next).pipe(
					Stream.switchMap(({ rows }) => {
						const item = rows[0];
						if (!item || item.due === never) return Stream.empty;
						return Stream.fromEffect(
							Effect.gen(function* () {
								// A timer may wake early, or a system clock may move backwards.
								let delay = item.due - (yield* clock);
								while (delay > 0) {
									yield* Effect.sleep(Math.min(delay, 7 * 86400000));
									delay = item.due - (yield* clock);
								}
								yield* fromRoam((call) => store.sweep({ board: item.board }, call));
							}),
						);
					}),
					Stream.runDrain,
					Effect.ensuring(
						Effect.sync(() => {
							once.clear();
							pilot.clear();
						}),
					),
				),
				ctx,
			),
		);
		return {};
	});
}
