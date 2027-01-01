// Private, process-local capabilities. Neither a prepared read nor a confirmation is a board receipt.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { epochOf } from "@earendil-works/pi-roam/v1";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { fromRoam, refusal, type RoamError } from "../../shared/roam.ts";
import type { BoardId, OncePlan } from "./contract.ts";
import { messages } from "./messages.ts";
import type { Capture } from "./model.ts";
import { limits, type readAggregate } from "./source/aggregate.ts";

const ttl = 15 * 60000;
export const unavailable = () =>
	refusal("strata: one-time preview unavailable", { message: messages.message("onceUnavailable") });
type CurrentHome = () => string | undefined;
interface Owner {
	actor: string;
	board: BoardId;
	hold: string;
}
export class OnceAccess extends Context.Service<
	OnceAccess,
	Owner & {
		person?: string;
		check: Effect.Effect<{ home: string; revision: number }, RoamError>;
		publish: (id: string, bindHome: (current: CurrentHome) => void) => Effect.Effect<{ id: string }, RoamError>;
	}
>()("regolith.strata/OnceAccess") {}

type Ticket = Owner & {
	plan: OncePlan;
	stop: AbortController;
	deadline: number;
	timer: NodeJS.Timeout;
	stage:
		| { kind: "prepared" }
		| { kind: "reading" }
		| { kind: "private"; snapshot: Capture; confirmation: string }
		| { kind: "sharing"; snapshot: Capture; home?: CurrentHome };
};

// The entire preview is also the disclosure projection. No fields come from a board definition or a source envelope.
export function project(plan: OncePlan, counts: readonly number[], now: number): Capture {
	const { base, window, stepMs, service, region } = plan;
	const synthetic = plan.source === limits.source;
	return {
		id: randomUUID(),
		revision: base,
		createdAt: epochOf(now),
		definition: {
			scope: { window, stepMs, service, region },
			panels: [
				{
					kind: "plot",
					input: "series",
					id: "events",
					title: synthetic ? "Synthetic event counts" : "Event counts",
				},
			],
			links: [],
		},
		frames: {
			version: synthetic ? "synthetic-counts.v1" : "counts.v1",
			coverage: window,
			truncated: false,
			logs: [],
			events: [],
			spans: [],
			series: [
				{
					id: "counts",
					label: synthetic ? "Synthetic events" : "Events",
					unit: "count",
					aggregation: "count",
					stepMs,
					offsetMs: 0,
					samples: counts.map((value, index) => ({ at: epochOf(window.from + index * stepMs), value })),
				},
			],
		},
	};
}

export function createOnce(clock: Effect.Effect<number>, read: typeof readAggregate) {
	const tickets = new Map<string, Ticket>();
	function remove(ticket: Ticket) {
		tickets.delete(ticket.plan.id);
		clearTimeout(ticket.timer);
		ticket.stop.abort();
	}
	// The ticket outlives the preparing call. Its timer and cancellation belong to the registry,
	// not a request fiber. A monotonic ceiling also bounds lifetime across wall clock changes.
	function retain(owner: Owner, plan: OncePlan) {
		const ticket: Ticket = {
			...owner,
			plan,
			stage: { kind: "prepared" },
			stop: new AbortController(),
			deadline: performance.now() + ttl,
			timer: setTimeout(() => remove(ticket), ttl).unref(),
		};
		tickets.set(plan.id, ticket);
		return ticket;
	}
	function valid(ticket: Ticket, now: number) {
		return !ticket.stop.signal.aborted && now < ticket.plan.expiresAt && performance.now() < ticket.deadline;
	}
	const lookup = Effect.fnUntraced(function* (id: string) {
		const { actor, board, hold } = yield* OnceAccess;
		const ticket = tickets.get(id);
		if (!ticket || ticket.actor !== actor || ticket.board !== board || ticket.hold !== hold)
			return yield* unavailable();
		return ticket;
	});
	const verify = Effect.fnUntraced(function* (ticket: Ticket) {
		const { check } = yield* OnceAccess;
		const { revision, home } = yield* check;
		const now = yield* clock;
		if (!valid(ticket, now) || revision !== ticket.plan.base || home !== ticket.plan.home)
			return yield* unavailable();
		return now;
	});
	const prepare = Effect.fnUntraced(function* (base: number) {
		const { actor, board, hold, check } = yield* OnceAccess;
		const { home, revision } = yield* check;
		const now = yield* clock;
		if (base !== revision) return yield* unavailable();
		// A page can disappear before it receives the ID to revoke. Reclaim only this
		// person's oldest unapproved plan, never a read in flight or a reviewed result.
		let owned = 0;
		let oldest: Ticket | undefined;
		for (const ticket of tickets.values()) {
			if (!valid(ticket, now)) remove(ticket);
			else if (ticket.actor === actor) {
				owned++;
				if (ticket.stage.kind === "prepared") oldest ??= ticket;
			}
		}
		if (tickets.size >= 128 || owned >= 8) {
			if (!oldest) return yield* refusal("strata: preview limit", { message: messages.message("busy") });
			remove(oldest);
		}
		const end = Math.floor(now / limits.stepMs) * limits.stepMs;
		const plan: OncePlan = {
			...limits,
			id: randomUUID(),
			base,
			board,
			home,
			expiresAt: now + ttl,
			window: { from: epochOf(end - limits.stepMs * limits.buckets), to: epochOf(end) },
			service: "sample",
			region: "all",
		};
		const ticket = retain({ actor, board, hold }, plan);
		return yield* Effect.sync(() => structuredClone(plan)).pipe(
			Effect.onInterrupt(() => Effect.sync(() => remove(ticket))),
		);
	});
	const approve = Effect.fnUntraced(function* (plan: OncePlan) {
		const ticket = yield* lookup(plan.id);
		if (ticket.stage.kind !== "prepared") return yield* unavailable();
		// Claim synchronously before any access check or source call. A failed attempt is never restored.
		ticket.stage = { kind: "reading" };
		return yield* Effect.gen(function* () {
			if (!isDeepStrictEqual(ticket.plan, plan)) return yield* unavailable();
			yield* verify(ticket);
			const counts = yield* fromRoam((call) => {
				const signal = AbortSignal.any([ticket.stop.signal, ...(call.abortSignal ? [call.abortSignal] : [])]);
				signal.throwIfAborted();
				return read({ ...ticket.plan.window }, signal);
			}).pipe(Effect.timeout(limits.timeoutMs), Effect.mapError(unavailable));
			const now = yield* verify(ticket);
			const snapshot = project(ticket.plan, counts, now);
			const confirmation = randomUUID();
			ticket.stage = { kind: "private", snapshot, confirmation };
			return { snapshot: structuredClone(snapshot), confirmation };
		}).pipe(Effect.onError(() => Effect.sync(() => remove(ticket))));
	});
	const share = Effect.fnUntraced(function* (id: string, confirmation: string) {
		const { publish } = yield* OnceAccess;
		const ticket = yield* lookup(id);
		const { stage } = ticket;
		if (stage.kind !== "private" || stage.confirmation !== confirmation) return yield* unavailable();
		// This confirmation can only append this projection to this board for all current and future readers.
		ticket.stage = { kind: "sharing", snapshot: stage.snapshot };
		return yield* verify(ticket).pipe(
			Effect.andThen(() =>
				publish(id, (home) => {
					if (ticket.stage.kind === "sharing") ticket.stage.home = home;
				}),
			),
			Effect.ensuring(Effect.sync(() => remove(ticket))),
		);
	});
	const revoke = Effect.fnUntraced(function* (id: string) {
		remove(yield* lookup(id));
		return null;
	});
	return {
		prepare,
		approve,
		share,
		revoke,
		clear(board?: BoardId) {
			for (const ticket of tickets.values()) if (board === undefined || ticket.board === board) remove(ticket);
		},
		committing(board: BoardId, id: string) {
			const ticket = tickets.get(id);
			if (!ticket || ticket.board !== board || ticket.stage.kind !== "sharing") throw unavailable().cause;
			return {
				snapshot: ticket.stage.snapshot,
				// tx.check cannot suspend. Both the server clock and test clock are synchronous;
				// sample at commit, not when the storage transaction began.
				check() {
					if (
						!valid(ticket, Effect.runSync(clock)) ||
						ticket.stage.kind !== "sharing" ||
						ticket.stage.home?.() !== ticket.plan.home
					)
						throw unavailable().cause;
				},
			};
		},
	};
}
export type Once = ReturnType<typeof createOnce>;
