// One volatile inbox per already-running session. The only push is an opaque nonce; the worker
// has to claim it, check again immediately before its call, then return the bounded projection.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
	allow,
	constant,
	deny,
	epochOf,
	type FacetHost,
	type PiRoamPrincipal,
	type SessionId,
	type ThingId,
	untilAborted,
	type Writable,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { refusal, type RoamError, runRoam } from "../../../shared/roam.ts";
import type { BoardId, McpPlan } from "../contract.ts";
import { messages } from "../messages.ts";
import type { Capture } from "../model.ts";
import { OnceAccess } from "../once.ts";
import { datadogQuery, datadogTool, validDatabase } from "./datadog-template.ts";
import { McpChannel, mcpLimits, mcpSelector } from "./mcp-channel.ts";

const ttl = 300_000;
export const validMcpId = Schema.is(
	Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[57][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)),
);
export const mcpUnavailable = () =>
	refusal("strata: session preview unavailable", { message: messages.message("mcpUnavailable") });
export class McpSession extends Context.Service<
	McpSession,
	{
		session: SessionId;
		// Session send, source configure and the worker's own edit/use, not a server impersonating a worker.
		authorize: (source: ThingId) => Effect.Effect<string, RoamError>;
	}
>()("regolith.strata/McpSession") {}

type Values = (number | null)[];
interface Listing {
	session: SessionId;
	incarnation: string;
	source: ThingId;
	fingerprint: string;
	pending: Writable<string | null>;
	live: () => boolean;
}
type Answer = Values | "tool" | "reply" | null;
interface Dispatch {
	stage: "queued" | "claimed" | "validated" | "finished";
	verify: Effect.Effect<number, RoamError>;
	answer: PromiseWithResolvers<Answer>;
}
interface Ticket {
	listing: Listing;
	actor: string;
	plan: McpPlan;
	stage: "prepared" | "running" | "delivered";
	dispatch?: Dispatch;
	deadline: number;
	timer: NodeJS.Timeout;
}

function snapshot(plan: McpPlan, values: Values, now: number): Capture {
	const { stepMs, window } = plan;
	const title = "New connections";
	return {
		id: randomUUID(),
		createdAt: epochOf(now),
		revision: plan.base,
		definition: {
			scope: { window: { ...window }, stepMs, service: "database", region: "all" },
			panels: [{ id: "connections", kind: "plot", input: "series", title }],
			links: [],
		},
		frames: {
			version: "connections.v1",
			coverage: { ...window },
			truncated: false,
			spans: [],
			logs: [],
			events: [],
			series: [
				{
					id: "connections",
					label: title,
					unit: "count",
					aggregation: "sum",
					stepMs,
					offsetMs: 0,
					samples: values.map((value, i) => ({ at: epochOf(window.from + i * stepMs), value })),
				},
			],
		},
	};
}

export function serveMcp(
	host: FacetHost<PiRoamPrincipal>,
	clock: Effect.Effect<number>,
	trusted?: () => string | undefined,
) {
	const listings = new Map<SessionId, Listing>();
	const tickets = new Map<string, Ticket>();
	function end(ticket: Ticket) {
		const { pending } = ticket.listing;
		ticket.dispatch?.answer.resolve(null);
		delete ticket.dispatch;
		if (pending.value === ticket.plan.id && ticket.listing.live()) pending.set(null);
	}
	function remove(ticket: Ticket) {
		tickets.delete(ticket.plan.id);
		clearTimeout(ticket.timer);
		end(ticket);
	}
	function withdraw(listing: Listing) {
		if (listings.get(listing.session) === listing) listings.delete(listing.session);
		for (const t of tickets.values()) if (t.listing === listing) remove(t);
	}
	function live(ticket: Ticket, now: number) {
		const { listing, plan } = ticket;
		return (
			tickets.get(plan.id) === ticket &&
			listings.get(plan.session) === listing &&
			listing.live() &&
			now < plan.expiresAt &&
			performance.now() < ticket.deadline
		);
	}
	function retain(plan: McpPlan, actor: string, listing: Listing) {
		let count = 0;
		let oldest: Ticket | undefined;
		for (const ticket of tickets.values())
			if (ticket.actor === actor) {
				count++;
				if (ticket.stage !== "running") oldest ??= ticket;
			}
		if (count >= 8 || tickets.size >= 128) {
			if (!oldest) return false;
			remove(oldest);
		}
		const ticket: Ticket = {
			actor,
			listing,
			plan,
			stage: "prepared",
			deadline: performance.now() + ttl,
			timer: setTimeout(() => remove(ticket), ttl).unref(),
		};
		tickets.set(plan.id, ticket);
		return true;
	}
	// Keep no approval in the worker's state: an incarnation change or a dropped hold invalidates the mailbox.
	host.serve(
		McpChannel,
		({ session }, _principal, _admitted, self) => {
			const refs = host.references(McpChannel);
			const runtime = self.registry(ServerRuntime);
			const source = trusted?.();
			const allowed = validMcpId(source) ? (source as ThingId) : null;
			const missing = self.writable(true);
			const pending = self.writable<string | null>(null);
			let closed = false;
			let reported: Listing | undefined;
			function present(incarnation: string) {
				// Presence is also available on the in-process harness. Reject a superseded link even
				// if its last hold has not left the presence list yet.
				const current = runtime.value.currentWorker(session);
				if (current !== undefined && current !== incarnation) return false;
				return (
					!closed &&
					refs.value.some(
						(r) =>
							r.params.session === session &&
							r.incarnation === incarnation &&
							r.principal?.kind === "worker" &&
							r.principal.session === session,
					)
				);
			}
			function reset() {
				if (reported) withdraw(reported);
				reported = undefined;
			}
			self.on(refs, () => {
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
			const advance = Effect.fnUntraced(function* (
				id: string,
				incarnation: string,
				stage: Dispatch["stage"],
				next: Dispatch["stage"],
			) {
				const ticket = tickets.get(id);
				const dispatch = ticket?.dispatch;
				if (
					!ticket ||
					!dispatch ||
					ticket.listing !== reported ||
					ticket.listing.incarnation !== incarnation ||
					pending.value !== id ||
					dispatch.stage !== stage
				)
					return yield* mcpUnavailable();
				const now = yield* dispatch.verify.pipe(Effect.tapError(() => Effect.sync(() => remove(ticket))));
				if (!live(ticket, now) || ticket.dispatch !== dispatch || dispatch.stage !== stage)
					return yield* mcpUnavailable();
				dispatch.stage = next;
				return { ticket, dispatch };
			});
			async function finish(id: string, values: Answer, incarnation: string) {
				const ticket = tickets.get(id);
				const dispatch = ticket?.dispatch;
				if (
					!ticket ||
					!dispatch ||
					ticket.listing !== reported ||
					ticket.listing.incarnation !== incarnation ||
					!present(incarnation) ||
					dispatch.stage === "finished" ||
					(values && dispatch.stage !== "validated")
				)
					throw mcpUnavailable().cause;
				dispatch.stage = "finished";
				dispatch.answer.resolve(Array.isArray(values) ? [...values] : values);
				return null;
			}
			return {
				allowed: constant(allowed ? mcpSelector(allowed, session) : null),
				missing: self.derive([missing], ([v]) => v),
				pending: self.derive([pending], ([v]) => v),
				report: async ({ sources }, ctx) => {
					const { incarnation } = ctx;
					const item = sources[0];
					if (!present(incarnation) || (item && item.id !== allowed)) throw mcpUnavailable().cause;
					if (reported?.incarnation !== incarnation || reported?.fingerprint !== item?.fingerprint) {
						reset();
						pending.set(null);
						if (item && allowed) {
							reported = {
								session,
								incarnation,
								source: allowed,
								fingerprint: item.fingerprint,
								pending,
								live: () => present(incarnation),
							};
							listings.set(session, reported);
						}
					}
					missing.set(false);
					return null;
				},
				claim: ({ id }, ctx) =>
					runRoam(
						advance(id, ctx.incarnation, "queued", "claimed").pipe(
							Effect.map(({ ticket }) => structuredClone(ticket.plan)),
						),
						ctx,
					),
				validate: ({ id }, ctx) =>
					runRoam(
						advance(id, ctx.incarnation, "claimed", "validated").pipe(
							Effect.as(true),
							Effect.orElseSucceed(() => false),
						),
						ctx,
					),
				finish: ({ id, values }, ctx) => finish(id, values, ctx.incarnation),
				fail: ({ id, reason }, ctx) => finish(id, reason, ctx.incarnation),
			};
		},
		{
			accepts: { 1: {} },
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session ? allow({}) : deny("strata: worker only"),
				),
		},
	);

	const inspect = Effect.fnUntraced(function* () {
		const { session, authorize } = yield* McpSession;
		const { board, actor, check } = yield* OnceAccess;
		const listing = listings.get(session);
		if (!listing?.live()) return yield* mcpUnavailable();
		const name = yield* authorize(listing.source);
		const { home, revision } = yield* check;
		const now = yield* clock;
		if (!listing.live() || listings.get(session) !== listing || !revision) return yield* mcpUnavailable();
		return { listing, actor, board, session, name, home, revision, now };
	});
	const sources = inspect().pipe(
		Effect.map(({ listing, name }) => [{ id: String(listing.source), name }]),
		Effect.orElseSucceed(() => []),
	);
	const prepare = Effect.fnUntraced(function* ({
		source,
		base,
		database,
	}: {
		source: string;
		base: number;
		database: string;
	}) {
		if (!validDatabase(database)) return yield* mcpUnavailable();
		const { listing, actor, board, session, name, home, revision, now } = yield* inspect();
		if (listing.source !== source || base !== revision) return yield* mcpUnavailable();
		const to = Math.floor(now / mcpLimits.stepMs) * mcpLimits.stepMs;
		const plan: McpPlan = {
			...mcpLimits,
			id: randomUUID(),
			session,
			board,
			base,
			home,
			source,
			name,
			fingerprint: listing.fingerprint,
			database,
			query: datadogQuery(database),
			tool: datadogTool,
			window: { from: epochOf(to - mcpLimits.buckets * mcpLimits.stepMs), to: epochOf(to) },
			expiresAt: now + ttl,
		};
		if (!retain(plan, actor, listing)) return yield* mcpUnavailable();
		return structuredClone(plan);
	}, Effect.mapError(mcpUnavailable));
	const lookup = Effect.fnUntraced(function* (id: string) {
		const { actor, board, hold } = yield* OnceAccess;
		const t = tickets.get(id);
		if (!t || t.actor !== actor || t.plan.board !== board || t.plan.session !== hold) return yield* mcpUnavailable();
		return t;
	});
	const verify = Effect.fnUntraced(function* (ticket: Ticket) {
		const { listing, actor, board, home, revision, name, now } = yield* inspect();
		const { plan } = ticket;
		if (
			!live(ticket, now) ||
			ticket.actor !== actor ||
			plan.board !== board ||
			ticket.listing !== listing ||
			plan.home !== home ||
			plan.base !== revision ||
			plan.name !== name
		)
			return yield* mcpUnavailable();
		return now;
	}, Effect.mapError(mcpUnavailable));
	const current = Effect.fnUntraced(
		function* (id: string) {
			const ticket = yield* lookup(id);
			// The page cancels an in-flight status check when approval begins. Only a denial withdraws it.
			yield* verify(ticket).pipe(Effect.tapError(() => Effect.sync(() => remove(ticket))));
			return true;
		},
		Effect.orElseSucceed(() => false),
	);
	const approve = Effect.fnUntraced(function* (plan: McpPlan) {
		const ticket = yield* lookup(plan.id);
		if (ticket.stage !== "prepared") return yield* mcpUnavailable();
		ticket.stage = "running";
		return yield* Effect.gen(function* () {
			if (!isDeepStrictEqual(ticket.plan, plan)) return yield* mcpUnavailable();
			const access = yield* OnceAccess;
			const session = yield* McpSession;
			const check = verify(ticket).pipe(
				Effect.provideService(OnceAccess, access),
				Effect.provideService(McpSession, session),
			);
			yield* check;
			const { pending } = ticket.listing;
			if (pending.value !== null) return yield* mcpUnavailable();
			const answer = Promise.withResolvers<Answer>();
			ticket.dispatch = { stage: "queued", verify: check, answer };
			pending.set(ticket.plan.id);
			const values = yield* Effect.promise(() => answer.promise);
			if (!values) return yield* mcpUnavailable();
			// A reason can also reveal something about the source. Recheck before returning it.
			const now = yield* check;
			if (typeof values === "string" || !values.some((v) => v !== null)) {
				const key = values === "tool" ? "mcpTool" : values === "reply" ? "mcpReply" : "mcpNoData";
				return yield* refusal("strata: session preview failed", { message: messages.message(key) });
			}
			ticket.stage = "delivered";
			end(ticket);
			return { snapshot: snapshot(ticket.plan, values, now) };
		}).pipe(
			Effect.timeoutOrElse({ duration: mcpLimits.timeoutMs, orElse: mcpUnavailable }),
			Effect.onError(() => Effect.sync(() => remove(ticket))),
		);
	});
	const revoke = Effect.fnUntraced(function* (id: string) {
		remove(yield* lookup(id));
		return null;
	});
	return {
		prepare,
		sources,
		current,
		approve,
		revoke,
		clear(board: BoardId) {
			for (const t of tickets.values()) if (t.plan.board === board) remove(t);
		},
	};
}
