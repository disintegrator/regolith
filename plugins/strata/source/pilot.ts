// A pilot ticket binds one reviewed offer. It never stores an answer or shares a namespace with local previews.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { refusal, RoamContext, runRoam } from "../../../shared/roam.ts";
import type { BoardId, PilotPlan } from "../contract.ts";
import { messages } from "../messages.ts";
import { OnceAccess, project } from "../once.ts";
import type { Grant, Lease, PilotProvider, Subject } from "./grant.ts";
import { limits } from "./limits.ts";

const unavailable = () =>
	refusal("strata: private pilot unavailable", { message: messages.message("pilotUnavailable") });
const ttl = 15 * 60000;
const decode = Schema.decodeUnknownEffect(
	Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000000 }))).check(
		Schema.isBetweenLength(limits.buckets, limits.buckets),
	),
);
interface Ticket {
	subject: Subject;
	grant: Grant;
	plan: PilotPlan;
	stage: "prepared" | "reading" | "delivered";
	stop: AbortController;
	deadline: number;
	timer: NodeJS.Timeout;
}

// Cancellation must reach the operator gate as well as the transport. Never propagate a provider error.
function bounded<A>(request: (signal: AbortSignal) => Promise<A>, ...signals: AbortSignal[]) {
	return Effect.tryPromise({
		try: (signal) => {
			const combined = AbortSignal.any([signal, ...signals]);
			combined.throwIfAborted();
			return request(combined);
		},
		catch: unavailable,
	}).pipe(Effect.timeout(limits.timeoutMs), Effect.mapError(unavailable));
}

export function createPilot(clock: Effect.Effect<number>, provider?: PilotProvider) {
	const tickets = new Map<string, Ticket>();
	function remove(ticket: Ticket) {
		tickets.delete(ticket.plan.id);
		clearTimeout(ticket.timer);
		ticket.stop.abort();
	}
	function valid(ticket: Ticket, now: number) {
		return !ticket.stop.signal.aborted && now < ticket.plan.expiresAt && performance.now() < ticket.deadline;
	}
	function retain(subject: Subject, grant: Grant, now: number) {
		let owned = 0;
		let oldest: Ticket | undefined;
		for (const ticket of tickets.values()) {
			if (!valid(ticket, now)) remove(ticket);
			else if (ticket.subject.person === subject.person) {
				owned++;
				if (ticket.stage !== "reading") oldest ??= ticket;
			}
		}
		if (owned >= 8 || tickets.size >= 128) {
			if (!oldest) return;
			remove(oldest);
		}
		const duration = Math.min(ttl, grant.expiresAt - now);
		const { board, base, home } = subject;
		const plan: PilotPlan = {
			...limits,
			id: randomUUID(),
			board,
			base,
			home,
			source: "https.v1",
			revision: grant.revision,
			origin: grant.origin,
			window: { ...grant.window },
			expiresAt: now + duration,
			service: "sample",
			region: "all",
		};
		const ticket: Ticket = {
			plan,
			subject,
			grant,
			stage: "prepared",
			stop: new AbortController(),
			deadline: performance.now() + duration,
			timer: setTimeout(() => remove(ticket), duration).unref(),
		};
		tickets.set(plan.id, ticket);
		return ticket;
	}
	const offer = Effect.fnUntraced(function* (base?: number) {
		if (!provider) return yield* unavailable();
		const { person, board, hold, check } = yield* OnceAccess;
		const { home, revision } = yield* check;
		if (!person || revision < 1 || (base !== undefined && revision !== base)) return yield* unavailable();
		const subject: Subject = { person, board, hold, home, base: revision };
		const grant = yield* bounded((signal) => provider.offer(subject, signal));
		if (!grant) return yield* unavailable();
		// An offer discloses the reviewed origin. Do not release it after a slow lookup if the hold changed.
		const current = yield* check;
		const now = yield* clock;
		if (
			current.home !== home ||
			current.revision !== revision ||
			grant.expiresAt <= now ||
			grant.window.from % limits.stepMs !== 0 ||
			grant.window.to - grant.window.from !== limits.stepMs * limits.buckets
		)
			return yield* unavailable();
		return { subject, grant: structuredClone(grant), now };
	});
	const available = offer().pipe(
		Effect.as(true),
		Effect.orElseSucceed(() => false),
	);
	const prepare = Effect.fnUntraced(function* (base: number) {
		const { subject, grant, now } = yield* offer(base);
		const ticket = retain(subject, grant, now);
		if (!ticket) return yield* unavailable();
		return structuredClone(ticket.plan);
	}, Effect.mapError(unavailable));
	const lookup = Effect.fnUntraced(function* (id: string) {
		const { person, board, hold } = yield* OnceAccess;
		const ticket = tickets.get(id);
		if (!ticket || person !== ticket.subject.person || board !== ticket.subject.board || hold !== ticket.subject.hold)
			return yield* unavailable();
		return ticket;
	});
	const verify = Effect.fnUntraced(function* (ticket: Ticket) {
		const { check } = yield* OnceAccess;
		const { home, revision } = yield* check;
		const now = yield* clock;
		if (home !== ticket.plan.home || revision !== ticket.plan.base || !valid(ticket, now))
			return yield* unavailable();
		return now;
	});
	const current = Effect.fnUntraced(
		function* (id: string) {
			if (!provider) return false;
			const ticket = yield* lookup(id);
			yield* verify(ticket);
			const ok = yield* bounded(async (signal) => {
				if (ticket.stage === "prepared")
					return isDeepStrictEqual(ticket.grant, await provider.offer(ticket.subject, signal));
				return ticket.stage === "delivered" && provider.current(ticket.subject, ticket.grant, signal);
			}, ticket.stop.signal);
			return ok && valid(ticket, yield* clock);
		},
		Effect.orElseSucceed(() => false),
	);
	const use = Effect.fnUntraced(function* (ticket: Ticket, lease: Lease) {
		const signals = [ticket.stop.signal, lease.signal];
		yield* verify(ticket);
		if (!(yield* bounded((signal) => lease.check(signal), ...signals))) return yield* unavailable();
		const access = yield* OnceAccess;
		const context = yield* RoamContext;
		let dispatched = false;
		// The credential broker can take time. Recheck at the send boundary, not merely on entering the broker.
		const counts = yield* bounded(
			(signal) =>
				lease.read({ ...ticket.plan.window }, signal, async () => {
					signal.throwIfAborted();
					if (dispatched) throw unavailable().cause;
					dispatched = true;
					await runRoam(
						Effect.provideService(verify(ticket), OnceAccess, access),
						withAbortSignal(signal, context),
					);
					signal.throwIfAborted();
				}),
			...signals,
		).pipe(Effect.flatMap(decode), Effect.mapError(unavailable));
		if (!(yield* bounded((signal) => lease.check(signal), ...signals))) return yield* unavailable();
		const now = yield* verify(ticket);
		if (!dispatched || lease.signal.aborted) return yield* unavailable();
		ticket.stage = "delivered";
		// Only the grant status is retained. No sharing confirmation, no server-side result.
		return { snapshot: project(structuredClone(ticket.plan), counts, now) };
	});
	const approve = Effect.fnUntraced(function* (plan: PilotPlan) {
		if (!provider) return yield* unavailable();
		const ticket = yield* lookup(plan.id);
		if (ticket.stage !== "prepared") return yield* unavailable();
		ticket.stage = "reading";
		return yield* Effect.gen(function* () {
			if (!isDeepStrictEqual(plan, ticket.plan)) return yield* unavailable();
			yield* verify(ticket);
			const { abortSignal } = yield* RoamContext;
			// The provider owns the durable claim across tickets and restarts. Never automatically retry it.
			const claim = bounded(
				async (signal) => {
					const lease = await provider.claim(ticket.subject, ticket.grant, signal);
					if (signal.aborted) {
						lease.close();
						signal.throwIfAborted();
					}
					return lease;
				},
				ticket.stop.signal,
				...(abortSignal ? [abortSignal] : []),
			);
			return yield* Effect.acquireUseRelease(
				claim,
				(lease) => use(ticket, lease),
				(lease) => Effect.sync(() => lease.close()),
			);
		}).pipe(Effect.onError(() => Effect.sync(() => remove(ticket))));
	}, Effect.mapError(unavailable));
	const revoke = Effect.fnUntraced(function* (id: string) {
		remove(yield* lookup(id));
		return null;
	});
	return {
		available,
		current,
		prepare,
		approve,
		revoke,
		clear(board?: BoardId) {
			for (const ticket of tickets.values()) if (!board || ticket.subject.board === board) remove(ticket);
		},
	};
}
