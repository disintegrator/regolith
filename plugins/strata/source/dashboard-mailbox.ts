// No server hold on a worker. Listings and the in-flight nonce exist only while the reporting link does.
import { isDeepStrictEqual } from "node:util";
import {
	allow,
	deny,
	type FacetHost,
	type PiRoamPrincipal,
	type SessionId,
	type Writable,
	constant,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import * as Effect from "effect/Effect";
import { refusal, runRoam, type RoamError } from "../../../shared/roam.ts";
import { BoardKind, type DashboardPlan, type DashboardResult } from "../contract.ts";
import { messages } from "../messages.ts";
import { DashboardChannel, type DashboardReport } from "./dashboard-channel.ts";
import { dashboardToolAllowed } from "./dashboard-tools.ts";

export const unavailable = () =>
	refusal("strata: dashboard unavailable", { message: messages.message("dashboardUnavailable") });
type Answer = DashboardResult["panels"] | "tool" | "empty" | "reply" | null;
export interface Cycle {
	id: string;
	plan: DashboardPlan;
	window: DashboardResult["window"];
	historicalTo?: DashboardResult["window"]["to"];
	// -1 = unclaimed. Each call consumes the next panel index before dispatch.
	next: number;
	deadline: number;
	check: Effect.Effect<number, RoamError>;
	answer: PromiseWithResolvers<Answer>;
}
export interface Inbox {
	sources: DashboardReport[];
	incarnation: string;
	live: () => boolean;
	pending: Writable<string | null>;
	cycle?: Cycle;
}
export function serveInbox(host: FacetHost<PiRoamPrincipal>, prune: () => void) {
	const boxes = new Map<SessionId, Inbox>();
	const boards = host.references(BoardKind.contract);
	function page(board: string, session: SessionId, person: string, tab: string) {
		return boards.value.some(
			(row) =>
				row.incarnation === tab &&
				row.principal?.kind === "person" &&
				row.principal.person === person &&
				row.params.thing === board &&
				row.params.workspace === session,
		);
	}
	host.serve(
		DashboardChannel,
		({ session }, _principal, _admitted, self) => {
			const workers = host.references(DashboardChannel);
			const runtime = self.registry(ServerRuntime);
			const missing = self.writable(true);
			const pending = self.writable<string | null>(null);
			let reported: Inbox | undefined;
			let closed = false;
			function present(incarnation: string) {
				const current = runtime.value.currentWorker(session);
				return (
					!closed &&
					(!current || current === incarnation) &&
					workers.value.some(
						(row) =>
							row.incarnation === incarnation &&
							row.principal?.kind === "worker" &&
							row.principal.session === session &&
							row.params.session === session,
					)
				);
			}
			function reset() {
				if (reported && boxes.get(session) === reported) boxes.delete(session);
				reported = undefined;
				prune();
			}
			self.on(boards, prune);
			self.on(workers, () => {
				if (reported && !reported.live()) {
					reset();
					pending.set(null);
					missing.set(true);
				}
			});
			self.onLive(async (ctx) => {
				try {
					await untilAborted(ctx);
				} finally {
					closed = true;
					reset();
				}
			});
			function active(id: string, incarnation: string) {
				const cycle = reported?.cycle;
				if (
					!cycle ||
					!reported ||
					reported.incarnation !== incarnation ||
					!reported.live() ||
					cycle.id !== id ||
					pending.value !== id ||
					performance.now() >= cycle.deadline
				)
					return;
				return cycle;
			}
			const advance = Effect.fnUntraced(function* (id: string, incarnation: string, index: number, legacy = false) {
				const cycle = active(id, incarnation);
				if (
					!cycle ||
					(legacy && cycle.historicalTo !== undefined) ||
					cycle.next !== index ||
					index >= cycle.plan.recipe.panels.length
				)
					return yield* unavailable();
				yield* cycle.check;
				if (cycle !== active(id, incarnation) || cycle.next !== index) return yield* unavailable();
				cycle.next++;
				return cycle;
			});
			async function finish(id: string, incarnation: string, value: Answer) {
				const cycle = active(id, incarnation);
				if (!cycle || cycle.next < -1 || (Array.isArray(value) && cycle.next !== cycle.plan.recipe.panels.length))
					throw unavailable().cause;
				cycle.next = -2;
				cycle.answer.resolve(value);
				return null;
			}
			return {
				missing: self.derive([missing], ([v]) => v),
				pending: self.derive([pending], ([v]) => v),
				report: async ({ sources }, { incarnation }) => {
					if (!present(incarnation)) throw unavailable().cause;
					if (
						Buffer.byteLength(JSON.stringify(sources)) > 524288 ||
						new Set(sources.map((s) => s.id)).size !== sources.length ||
						sources.some(
							(s) =>
								new Set(s.tools.map((t) => t.name)).size !== s.tools.length ||
								s.tools.some((t) => !dashboardToolAllowed(t.name)),
						)
					) {
						reset();
						pending.set(null);
						throw unavailable().cause;
					}
					if (!reported || reported.incarnation !== incarnation) {
						reset();
						pending.set(null);
						reported = { sources: [], incarnation, pending, live: () => present(incarnation) };
						boxes.set(session, reported);
					}
					const previous = reported.sources;
					reported.sources = sources.map(
						(source) => previous.find((old) => old.id === source.id && isDeepStrictEqual(source, old)) ?? source,
					);
					prune();
					missing.set(false);
					return null;
				},
				claim: ({ id }, ctx) =>
					runRoam(
						advance(id, ctx.incarnation, -1, true).pipe(
							Effect.map(({ plan, window }) => structuredClone({ plan, window })),
						),
						ctx,
					),
				claimCycle: ({ id }, ctx) =>
					runRoam(
						advance(id, ctx.incarnation, -1).pipe(
							Effect.map(({ plan, window, historicalTo }) =>
								structuredClone({ plan, window, historicalTo: historicalTo ?? null }),
							),
						),
						ctx,
					),
				validate: ({ id, index }, ctx) =>
					runRoam(
						advance(id, ctx.incarnation, index).pipe(
							Effect.as(true),
							Effect.orElseSucceed(() => false),
						),
						ctx,
					),
				finish: ({ id, values }, ctx) => finish(id, ctx.incarnation, values),
				fail: ({ id, reason }, ctx) => finish(id, ctx.incarnation, reason),
			};
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session ? allow({}) : deny("strata: worker only"),
				),
		},
	);
	return { boxes, page };
}
