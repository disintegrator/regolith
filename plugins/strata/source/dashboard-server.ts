// Registration persists a private recipe, never an approval. The page requests every cycle;
// the only timer is for teardown. There is no automatic first read, retry or catch-up.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
	BACKGROUND_CONTEXT,
	epochOf,
	type FacetHost,
	type PiRoamPrincipal,
	type ThingId,
} from "@earendil-works/pi-roam/v1";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { RoamContext, refusal, type RoamError } from "../../../shared/roam.ts";
import type { BoardId, DashboardPlan, DashboardResult } from "../contract.ts";
import { messages } from "../messages.ts";
import { OnceAccess } from "../once.ts";
import { serveProposals } from "./dashboard-proposals.ts";
import { McpSession } from "./mcp-server.ts";
import { dashboardArgs, dashboardWindow } from "./dashboard-args.ts";
import { serveInbox, unavailable, type Inbox, type Cycle } from "./dashboard-mailbox.ts";
import { dashboardLimits, validBinding, type DashboardBinding } from "./dashboard-recipe.ts";

const ttl = 3600000;
const timeoutMs = 30000;
type Registration = { base: number; binding: DashboardBinding };
export class DashboardAccess extends Context.Service<
	DashboardAccess,
	{
		tab: string;
		person: string;
		send: Effect.Effect<void, RoamError>;
		configure: (source: ThingId) => Effect.Effect<void, RoamError>;
		load: Effect.Effect<DashboardBinding | null, RoamError>;
		save: (binding: DashboardBinding) => Effect.Effect<null, RoamError>;
		remove: Effect.Effect<null, RoamError>;
	}
>()("regolith.strata/DashboardAccess") {}
interface Grant {
	person: string;
	tab: string;
	box: Inbox;
	selected: Inbox["sources"];
	plan: DashboardPlan;
	binding: DashboardBinding;
	state: "prepared" | "approved" | "paused";
	busy: boolean;
	remaining: number;
	nextAt: number;
	deadline: number;
	timer: NodeJS.Timeout;
}

// Enforce bounds across the whole board, not per reply. No panel can be omitted or substituted.
export function projected(plan: DashboardPlan, window: DashboardResult["window"], panels: DashboardResult["panels"]) {
	const { recipe } = plan;
	let count = 0,
		samples = 0;
	return (
		panels.length === recipe.panels.length &&
		panels.every(({ id, series }, i) => {
			const panel = recipe.panels[i]!;
			count += series.length;
			return (
				id === panel.id &&
				count <= dashboardLimits.series &&
				new Set(series.map((s) => s.id)).size === series.length &&
				series.every((s) => {
					samples += s.samples.length;
					return (
						samples <= dashboardLimits.samples &&
						s.unit === panel.unit &&
						s.aggregation === panel.aggregation &&
						s.offsetMs === 0 &&
						s.stepMs === dashboardLimits.stepMs &&
						s.samples.length === recipe.minutes &&
						s.samples.every(({ at }, j) => at === window.from + j * s.stepMs)
					);
				})
			);
		})
	);
}
export function serveDashboard(host: FacetHost<PiRoamPrincipal>, clock: Effect.Effect<number>) {
	const grants = new Map<string, Grant>();
	const proposals = serveProposals(host, clock);
	const { boxes, page } = serveInbox(host, () => {
		for (const g of grants.values()) if (!present(g)) destroy(g);
	});
	function present(g: Grant) {
		const { plan, box } = g;
		return (
			boxes.get(plan.session) === box &&
			box.live() &&
			g.selected.every((s) => box.sources.includes(s)) &&
			page(plan.board, plan.session, g.person, g.tab)
		);
	}
	function end(g: Grant) {
		const { box } = g;
		if (box.cycle?.plan !== g.plan) return;
		box.cycle.answer.resolve(null);
		delete box.cycle;
		if (box.live()) box.pending.set(null);
	}
	function destroy(g: Grant) {
		grants.delete(g.plan.id);
		clearTimeout(g.timer);
		end(g);
	}
	function invalidate(board: BoardId, person?: string) {
		for (const g of grants.values()) if (g.plan.board === board && (!person || g.person === person)) destroy(g);
	}
	const source = Effect.fnUntraced(function* (id: string) {
		const { session, authorize } = yield* McpSession;
		const box = boxes.get(session);
		const row = box?.sources.find((s) => s.id === id);
		if (!box?.live() || !row?.tools.length) return yield* unavailable();
		const name = yield* authorize(id as ThingId);
		if (name.length > 512 || boxes.get(session) !== box || !box.live() || !box.sources.includes(row))
			return yield* unavailable();
		return { id, row, name };
	});
	const sources = Effect.gen(function* () {
		const { session } = yield* McpSession;
		const { check } = yield* OnceAccess;
		const rows = boxes.get(session)?.sources ?? [];
		const listed = yield* Effect.forEach(
			rows,
			(row) =>
				source(row.id).pipe(
					Effect.map(({ id, name }) => [{ id, name }]),
					Effect.orElseSucceed(() => []),
				),
			{ concurrency: 4 },
		);
		yield* check;
		return listed.flat();
	}).pipe(Effect.orElseSucceed(() => []));
	const tools = Effect.fnUntraced(
		function* (id: string) {
			const { check } = yield* OnceAccess;
			const { row } = yield* source(id);
			yield* check;
			return structuredClone(row.tools);
		},
		Effect.orElseSucceed(() => []),
	);
	const inspect = Effect.fnUntraced(function* ({ base, binding }: Registration) {
		const { board, check } = yield* OnceAccess;
		const { session } = yield* McpSession;
		const { person, tab } = yield* DashboardAccess;
		const box = boxes.get(session);
		if (!box || binding.session !== session || !validBinding(binding)) return yield* unavailable();
		const rows = yield* Effect.forEach(new Set(binding.bindings.map((b) => b.source)), source, { concurrency: 4 });
		const bindings = [];
		for (const item of binding.bindings) {
			const entry = rows.find((s) => s.id === item.source);
			if (!entry?.row.tools.some((t) => t.name === item.tool && t.fingerprint === item.fingerprint))
				return yield* unavailable();
			bindings.push({ ...item, name: entry.name, generation: entry.row.generation });
		}
		const { home, revision } = yield* check;
		const now = yield* clock;
		const selected = rows.map((r) => r.row);
		if (
			revision !== base ||
			!page(board, session, person, tab) ||
			boxes.get(session) !== box ||
			!box.live() ||
			selected.some((s) => !box.sources.includes(s))
		)
			return yield* unavailable();
		return {
			person,
			tab,
			box,
			selected,
			now,
			details: { board, home, session, base, bindings, recipe: binding.recipe },
		};
	}, Effect.mapError(unavailable));
	const resolve = Effect.fnUntraced(function* (binding: DashboardBinding, now: number) {
		return yield* Effect.try({
			try: () => {
				const { recipe } = binding;
				const window = dashboardWindow(recipe.minutes, now);
				for (const panel of recipe.panels) dashboardArgs(panel, window, recipe.filters);
				return window;
			},
			catch: unavailable,
		});
	});
	const load = Effect.gen(function* () {
		const access = yield* DashboardAccess;
		const { session } = yield* McpSession;
		const { check } = yield* OnceAccess;
		yield* access.send;
		const binding = yield* access.load;
		if (binding && binding.session === session) {
			yield* Effect.forEach(
				new Set(binding.bindings.map((b) => b.source)),
				(id) => access.configure(id as ThingId),
				{ concurrency: 4, discard: true },
			);
			yield* check;
			return binding;
		}
		return null;
	}).pipe(Effect.mapError(unavailable));
	function exclusive<A, R>(action: Effect.Effect<A, RoamError, R>) {
		return Effect.gen(function* () {
			const { board } = yield* OnceAccess;
			const { person } = yield* DashboardAccess;
			return yield* proposals.exclusive(board, person, action);
		}).pipe(Effect.mapError(unavailable));
	}
	const save = (input: Registration & { trustReadOnly: boolean }, proposal?: string) =>
		exclusive(
			Effect.gen(function* () {
				if (!input.trustReadOnly) return yield* unavailable();
				const access = yield* DashboardAccess;
				if (proposal !== undefined && (yield* access.load) !== null) return yield* unavailable();
				const before = yield* inspect(input);
				const offered = ({ details, now }: typeof before) =>
					proposal === undefined ||
					proposals.matches(
						details.board,
						access.person,
						details.session,
						details.base,
						details.home,
						now,
						proposal,
					);
				if (!offered(before)) return yield* unavailable();
				yield* resolve(input.binding, before.now);
				invalidate(before.details.board, access.person);
				// Once a save commits, complete the recheck or clean up even if the page leaves.
				yield* Effect.gen(function* () {
					yield* access.save(input.binding);
					yield* Effect.gen(function* () {
						const after = yield* inspect(input);
						if (!offered(after) || !isDeepStrictEqual(before.details, after.details) || before.box !== after.box)
							return yield* unavailable();
						proposals.clear(before.details.board, access.person);
					}).pipe(Effect.onError(() => access.remove.pipe(Effect.ignore)));
				}).pipe(Effect.provideService(RoamContext, BACKGROUND_CONTEXT), Effect.uninterruptible);
				return null;
			}),
		);
	const remove = exclusive(
		Effect.gen(function* () {
			const { board, check } = yield* OnceAccess;
			const access = yield* DashboardAccess;
			yield* check;
			invalidate(board, access.person);
			proposals.clear(board, access.person);
			return yield* access.remove;
		}),
	);
	function expire(id: string) {
		return setTimeout(() => {
			const grant = grants.get(id);
			if (grant) destroy(grant);
		}, ttl).unref();
	}
	const prepare = (input: Registration) =>
		exclusive(
			Effect.gen(function* () {
				const access = yield* DashboardAccess;
				const binding = yield* access.load;
				if (!binding || !isDeepStrictEqual(binding, input.binding)) return yield* unavailable();
				const { person, tab, box, selected, now, details } = yield* inspect({ base: input.base, binding });
				yield* resolve(binding, now);
				const plan: DashboardPlan = { ...details, id: randomUUID(), timeoutMs, expiresAt: epochOf(now + ttl) };
				if (grants.size >= 128 || Array.from(grants.values()).filter((g) => g.person === person).length >= 8)
					return yield* unavailable();
				const grant: Grant = {
					person,
					tab,
					box,
					selected,
					binding,
					plan,
					state: "prepared",
					busy: false,
					nextAt: now,
					remaining: binding.recipe.refresh === 0 ? 1 : 3600 / binding.recipe.refresh,
					deadline: performance.now() + ttl,
					timer: expire(plan.id),
				};
				grants.set(plan.id, grant);
				return structuredClone(plan);
			}),
		);
	const lookup = Effect.fnUntraced(function* (id: string) {
		const { board, hold } = yield* OnceAccess;
		const { person, tab } = yield* DashboardAccess;
		const g = grants.get(id);
		if (!g || g.person !== person || g.tab !== tab || g.plan.board !== board || g.plan.session !== hold)
			return yield* unavailable();
		return g;
	});
	const verify = Effect.fnUntraced(function* (g: Grant) {
		const access = yield* DashboardAccess;
		if (!isDeepStrictEqual(yield* access.load, g.binding)) return yield* unavailable();
		const { plan } = g;
		const { details, now } = yield* inspect({ base: plan.base, binding: g.binding });
		if (
			grants.get(plan.id) !== g ||
			!present(g) ||
			now >= plan.expiresAt ||
			performance.now() >= g.deadline ||
			details.home !== plan.home ||
			!isDeepStrictEqual(details.bindings, plan.bindings)
		)
			return yield* unavailable();
		return now;
	}, Effect.mapError(unavailable));
	const current = Effect.fnUntraced(
		function* (id: string) {
			const g = yield* lookup(id);
			yield* verify(g).pipe(Effect.tapError(() => Effect.sync(() => destroy(g))));
			return true;
		},
		Effect.orElseSucceed(() => false),
	);
	const approve = Effect.fnUntraced(function* (plan: DashboardPlan) {
		const g = yield* lookup(plan.id);
		if (g.state !== "prepared") return yield* unavailable();
		if (!isDeepStrictEqual(g.plan, plan)) {
			destroy(g);
			return yield* unavailable();
		}
		yield* verify(g).pipe(Effect.tapError(() => Effect.sync(() => destroy(g))));
		if (grants.get(plan.id) !== g || g.state !== "prepared") return yield* unavailable();
		g.state = "approved";
		return { id: plan.id };
	});
	const refresh = Effect.fnUntraced(function* (id: string) {
		const g = yield* lookup(id);
		const now = yield* clock;
		if (g.busy || g.state !== "approved" || !g.remaining || now < g.nextAt) return yield* unavailable();
		g.busy = true;
		const deadline = performance.now() + timeoutMs;
		return yield* Effect.gen(function* () {
			const owner = yield* OnceAccess;
			const session = yield* McpSession;
			const access = yield* DashboardAccess;
			const check = verify(g).pipe(
				Effect.provideService(OnceAccess, owner),
				Effect.provideService(McpSession, session),
				Effect.provideService(DashboardAccess, access),
				Effect.tapError(() => Effect.sync(() => destroy(g))),
			);
			const start = yield* check;
			const window = yield* resolve(g.binding, start);
			const { box, plan } = g;
			if (
				grants.get(plan.id) !== g ||
				box.cycle ||
				box.pending.value !== null ||
				g.state !== "approved" ||
				start < g.nextAt ||
				!present(g) ||
				performance.now() >= deadline
			)
				return yield* unavailable();
			g.remaining--;
			g.nextAt = start + plan.recipe.refresh * 1000;
			const cycle: Cycle = {
				id: randomUUID(),
				plan,
				window,
				deadline,
				next: -1,
				check,
				answer: Promise.withResolvers(),
			};
			box.cycle = cycle;
			box.pending.set(cycle.id);
			const panels = yield* Effect.promise(() => cycle.answer.promise);
			if (!panels) return yield* unavailable();
			const delivered = yield* check;
			if (box.cycle !== cycle || performance.now() >= deadline || g.state !== "approved" || !present(g))
				return yield* unavailable();
			const valid = Array.isArray(panels) && projected(plan, window, panels);
			if (!valid || !panels.some((p) => p.series.some((s) => s.samples.some((sample) => sample.value !== null)))) {
				const key =
					panels === "tool" ? "dashboardTool" : panels === "empty" || valid ? "dashboardEmpty" : "dashboardReply";
				return yield* refusal("strata: dashboard refresh failed", { message: messages.message(key) });
			}
			end(g);
			g.busy = false;
			return { createdAt: epochOf(delivered), window, panels };
		}).pipe(
			Effect.timeoutOrElse({ duration: timeoutMs, orElse: unavailable }),
			Effect.onError(() => Effect.sync(() => destroy(g))),
		);
	});
	const pause = Effect.fnUntraced(function* (id: string) {
		const g = yield* lookup(id);
		if (g.busy || g.state !== "approved") destroy(g);
		else g.state = "paused";
		return null;
	});
	const revoke = Effect.fnUntraced(function* (id: string) {
		destroy(yield* lookup(id));
		return null;
	});
	return {
		sources,
		tools,
		save,
		remove,
		load,
		prepare,
		current,
		approve,
		refresh,
		pause,
		revoke,
		proposals,
		clear: (board: BoardId) => {
			invalidate(board);
			proposals.clear(board);
		},
	};
}
