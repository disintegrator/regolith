// An explicit visible-visit preference may outlive a page, but its grants never do.
// The page requests every cycle. The server never schedules, retries or catches up reads.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
	BACKGROUND_CONTEXT,
	epochOf,
	type FacetHost,
	type PersonId,
	type Reference,
	type PiRoamPrincipal,
	type ThingId,
} from "@earendil-works/pi-roam/v1";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { RoamContext, fromRoam, refusal, type RoamError } from "../../../shared/roam.ts";
import type { BoardId, DashboardPlan, DashboardResult, DashboardRange } from "../contract.ts";
import { messages } from "../messages.ts";
import { OnceAccess } from "../once.ts";
import type { DashboardStore } from "./dashboard-store.ts";
import { ProposalAccess, serveProposals } from "./dashboard-proposals.ts";
import { McpSession } from "./mcp-server.ts";
import { dashboardArgs, dashboardRangeEnd, dashboardWindow } from "./dashboard-args.ts";
import { serveInbox, unavailable, type Inbox, type Cycle } from "./dashboard-mailbox.ts";
import {
	dashboardLimits,
	validBinding,
	validPresentation,
	type DashboardPresentation,
	type DashboardRecipe,
	type DashboardBinding,
} from "./dashboard-recipe.ts";

const ttl = 3600000;
const rangeTtl = 300000;
const timeoutMs = 30000;
type Registration = { base: number; binding: DashboardBinding };
export class DashboardAccess extends Context.Service<
	DashboardAccess,
	{
		tab: string;
		person: PersonId;
		scope: ReturnType<typeof ProposalAccess.of> & { store: Reference<typeof DashboardStore> };
		hold: (authorized: Effect.Effect<void, RoamError>) => Effect.Effect<null, RoamError>;
		send: Effect.Effect<void, RoamError>;
		configure: (source: ThingId) => Effect.Effect<void, RoamError>;
		load: Effect.Effect<DashboardBinding | null, RoamError>;
		save: (binding: DashboardBinding, presentation?: DashboardPresentation) => Effect.Effect<null, RoamError>;
		remove: Effect.Effect<null, RoamError>;
	}
>()("regolith.strata/DashboardAccess") {}
// A wake-up belongs to one outstanding call only. No grant stores a snapshot.
type Notice = DashboardResult | "promote" | "stop";
interface Listener {
	wake?: (notice: Notice) => void;
}
interface Grant {
	person: string;
	tab: string;
	box: Inbox;
	selected: Inbox["sources"];
	plan: DashboardPlan;
	binding: DashboardBinding;
	automatic: boolean;
	// Active automatic grants point at the same primary (including itself).
	// A successor still follows until its own RPC acknowledges promotion.
	primary?: Grant;
	following?: boolean;
	listener?: Listener;
	historicalTo?: DashboardResult["window"]["to"];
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
	const proposals = serveProposals(clock);
	const { boxes, page } = serveInbox(host, () => {
		for (const g of grants.values()) if (!present(g)) destroy(g, workerPresent(g));
	});
	function workerPresent(g: Grant) {
		const { plan, box } = g;
		return boxes.get(plan.session) === box && box.live() && g.selected.every((s) => box.sources.includes(s));
	}
	function present(g: Grant) {
		return workerPresent(g) && page(g.plan.board, g.plan.session, g.person, g.tab);
	}
	function end(g: Grant) {
		const { box } = g;
		if (box.cycle?.plan !== g.plan) return;
		box.cycle.answer.resolve(null);
		delete box.cycle;
		if (box.live()) box.pending.set(null);
	}
	function notify(g: Grant, notice: Notice) {
		const listener = g.listener;
		if (!listener?.wake) return;
		const wake = listener.wake;
		delete listener.wake;
		wake(notice);
	}
	function detach(g: Grant, transfer: boolean) {
		const primary = g.primary;
		delete g.primary;
		notify(g, "stop");
		if (primary !== g) return;
		// Reserve exactly one successor synchronously. It cannot read until
		// follow() has rechecked its own permissions and returned the handoff.
		const peers = Array.from(grants.values()).filter((peer) => peer.primary === g);
		const eligible = (peer: Grant) => peer.remaining > 0 && performance.now() < peer.deadline && present(peer);
		const next = transfer && (peers.find((peer) => peer.listener?.wake && eligible(peer)) ?? peers.find(eligible));
		for (const peer of peers) {
			if (next) peer.primary = next;
			else destroy(peer);
		}
		if (next) notify(next, "promote");
	}
	function destroy(g: Grant, transfer = false) {
		if (!grants.delete(g.plan.id)) return;
		clearTimeout(g.timer);
		end(g);
		detach(g, transfer);
	}
	// A suspended machine may return with the wall clock past the deadline before
	// its teardown timers run. An old visit cannot reserve a slot in the meantime.
	function prune(now: number, scope: Pick<DashboardPlan, "base" | "board" | "home">, visit?: Grant) {
		for (const g of grants.values()) {
			// Status and panel checks only need to maintain their own group.
			if (visit && (visit.person !== g.person || scope.board !== g.plan.board)) continue;
			if (
				!workerPresent(g) ||
				(g.plan.board === scope.board && (g.plan.base !== scope.base || g.plan.home !== scope.home))
			)
				destroy(g);
			else if (
				now >= g.plan.expiresAt ||
				performance.now() >= g.deadline ||
				!page(g.plan.board, g.plan.session, g.person, g.tab)
			)
				destroy(g, true);
		}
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
	const metadata = Effect.fnUntraced(function* (recipe: DashboardRecipe, proposal?: string) {
		const { board, person, store, session } = (yield* DashboardAccess).scope;
		return yield* fromRoam((call) =>
			store.presentation({ board, person, session, recipe, ...(proposal === undefined ? {} : { proposal }) }, call),
		);
	});
	function compatible(
		recipe: DashboardRecipe,
		bindings: DashboardPlan["bindings"],
		presentation: DashboardPresentation | null,
	) {
		if (!presentation) return true;
		return (
			validPresentation(recipe, presentation) &&
			(presentation.sourceHints ?? []).every((h) =>
				bindings.some((b) => b.alias === h.alias && b.tool === h.tool && b.name === h.server),
			)
		);
	}
	const inspect = Effect.fnUntraced(function* ({ base, binding }: Registration, saving = false) {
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
		if (!saving && !compatible(binding.recipe, bindings, yield* metadata(binding.recipe)))
			return yield* unavailable();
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
	// Presentations have no authority. Resolve an exact saved or addressed recipe
	// through the same checks as its ordinary person-only read.
	const presentation = Effect.fnUntraced(function* ({ base, recipe }: { base: number; recipe: DashboardRecipe }) {
		const { scope } = yield* DashboardAccess;
		const { check } = yield* OnceAccess;
		const saved = yield* load;
		const readOffer = proposals.readStrict.pipe(Effect.provideService(ProposalAccess, scope));
		const offered = saved ? null : yield* readOffer;
		if (!isDeepStrictEqual((saved ?? offered)?.recipe, recipe)) return null;
		const sidecar = yield* metadata(recipe, offered?.id);
		// A concurrent edit or a failing metadata lookup must not silently replace
		// transformed views with raw panels. Only a confirmed absence means null.
		if (saved ? !isDeepStrictEqual(saved, yield* load) : offered?.id !== (yield* readOffer)?.id)
			return yield* unavailable();
		const { home, revision } = yield* check;
		if (revision !== base || (offered && (offered.base !== base || offered.home !== home)))
			return yield* unavailable();
		return sidecar;
	}, Effect.mapError(unavailable));
	function exclusive<A, R>(action: Effect.Effect<A, RoamError, R>) {
		return Effect.gen(function* () {
			const { board } = yield* OnceAccess;
			const { person } = yield* DashboardAccess;
			return yield* proposals.exclusive(board, person, action);
		}).pipe(Effect.mapError(unavailable));
	}
	const save = (
		input: Registration & { trustReadOnly: boolean; presentation?: DashboardPresentation },
		proposal?: string,
	) =>
		exclusive(
			Effect.gen(function* () {
				if (!input.trustReadOnly) return yield* unavailable();
				const access = yield* DashboardAccess;
				if (proposal !== undefined && (yield* access.load) !== null) return yield* unavailable();
				const before = yield* inspect(input, true);
				const { details, now } = before;
				const views = input.presentation ?? (yield* metadata(input.binding.recipe, proposal));
				if (!compatible(input.binding.recipe, details.bindings, views)) return yield* unavailable();
				if (
					proposal !== undefined &&
					!(yield* proposals.matches(
						access.scope.store,
						details.board,
						access.person,
						details.session,
						details.base,
						details.home,
						now,
						proposal,
					))
				)
					return yield* unavailable();
				yield* resolve(input.binding, before.now);
				invalidate(before.details.board, access.person);
				// Once a save commits, complete the recheck or clean up even if the page leaves.
				yield* Effect.gen(function* () {
					if (proposal === undefined) yield* access.save(input.binding, input.presentation);
					else
						yield* fromRoam((call) =>
							access.scope.store.register(
								{
									board: details.board,
									person: access.person,
									binding: input.binding,
									id: proposal,
									...(input.presentation === undefined ? {} : { presentation: input.presentation }),
									base: details.base,
									home: details.home,
								},
								call,
							),
						);
					yield* Effect.gen(function* () {
						const after = yield* inspect(input);
						if (!isDeepStrictEqual(before.details, after.details) || before.box !== after.box)
							return yield* unavailable();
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
			return yield* access.remove;
		}),
	);
	// These checks do not require a running worker. They're also the gate *before* a
	// cold SessionStart. The actual read still requires fresh, pinned live listings.
	const preference = Effect.fnUntraced(function* (base: number, binding: DashboardBinding, home: string) {
		const { store, board, person, session } = (yield* DashboardAccess).scope;
		if (!binding.recipe.refresh || binding.session !== session) return false;
		return yield* fromRoam((call) => store.auto({ board, person, base, binding, home }, call));
	});
	const canVisit = Effect.fnUntraced(function* (base: number, automatic: boolean) {
		const { scope, load, send, tab } = yield* DashboardAccess;
		const { board, store, session, person } = scope;
		const { check } = yield* OnceAccess;
		const { authorize } = yield* McpSession;
		yield* send;
		const { home, revision } = yield* check;
		if (base !== revision || !page(board, session, person, tab)) return yield* unavailable();
		const draft = automatic ? null : yield* fromRoam((call) => store.proposal({ board, person }, call));
		const binding = yield* load;
		if (!binding) {
			if (!draft || draft.session !== session || draft.home !== home || draft.base !== base)
				return yield* unavailable();
			const sender = yield* scope.sender;
			if (sender?.home !== home || sender.revision !== base || (yield* clock) >= draft.expiresAt)
				return yield* unavailable();
		} else {
			if (binding.session !== session) return yield* unavailable();
			yield* Effect.forEach(new Set(binding.bindings.map((b) => b.source)), (id) => authorize(id as ThingId), {
				concurrency: 4,
				discard: true,
			});
			if (automatic && !(yield* preference(base, binding, home))) return yield* unavailable();
		}
		if (!page(board, session, person, tab)) return yield* unavailable();
		return { home, binding, draft };
	}, Effect.mapError(unavailable));
	const auto = (base: number) =>
		canVisit(base, true).pipe(
			Effect.as(true),
			Effect.orElseSucceed(() => false),
		);
	const hold = Effect.fnUntraced(function* ({ base, automatic }: { base: number; automatic: boolean }) {
		const access = yield* DashboardAccess;
		const owner = yield* OnceAccess;
		const session = yield* McpSession;
		const first = yield* canVisit(base, automatic);
		let saved = first.binding;
		const authorized = Effect.gen(function* () {
			const current = yield* canVisit(base, automatic);
			if (
				first.home !== current.home ||
				(saved
					? !isDeepStrictEqual(saved, current.binding)
					: !current.binding && first.draft?.id !== current.draft?.id)
			)
				return yield* unavailable();
			// An explicitly started proposal may become the person's own registration while held.
			saved = current.binding;
		}).pipe(
			Effect.provideService(DashboardAccess, access),
			Effect.provideService(OnceAccess, owner),
			Effect.provideService(McpSession, session),
		);
		return yield* access.hold(authorized).pipe(Effect.timeoutOrElse({ duration: ttl + 300000, orElse: unavailable }));
	});
	const setAuto = (input: Registration & { enabled: boolean }) =>
		exclusive(
			Effect.gen(function* () {
				const { base, binding, enabled } = input;
				const { scope, load } = yield* DashboardAccess;
				const { board, person, session, store } = scope;
				if (binding.session !== session || !isDeepStrictEqual(binding, yield* load)) return yield* unavailable();
				if (!enabled) {
					yield* (yield* OnceAccess).check;
					for (const g of grants.values())
						if (g.automatic && g.person === person && g.plan.board === board) destroy(g);
					return yield* fromRoam((call) => store.disableAuto({ board, person }, call));
				}
				if (!binding.recipe.refresh) return yield* unavailable();
				const before = yield* inspect(input);
				yield* resolve(binding, before.now);
				return yield* Effect.gen(function* () {
					yield* fromRoam((call) =>
						store.setAuto({ board, person, base, home: before.details.home, binding, enabled: true }, call),
					);
					return yield* Effect.gen(function* () {
						const after = yield* inspect(input);
						if (!isDeepStrictEqual(before.details, after.details) || before.box !== after.box)
							return yield* unavailable();
						return null;
					}).pipe(
						Effect.onError(() =>
							fromRoam((call) => store.disableAuto({ board, person }, call)).pipe(Effect.ignore),
						),
					);
				}).pipe(Effect.provideService(RoamContext, BACKGROUND_CONTEXT), Effect.uninterruptible);
			}),
		);
	function expire(id: string, lifetime: number) {
		return setTimeout(() => {
			const grant = grants.get(id);
			if (grant) destroy(grant, true);
		}, lifetime).unref();
	}
	// Registration edits still fail closed on conflict. Simultaneous prepares and
	// approvals for a visit, however, can queue behind each other (up to the grant caps).
	const arrivals = new Map<string, { gate: Semaphore.Semaphore; count: number }>();
	function arrival<A, R>(action: Effect.Effect<A, RoamError, R>) {
		return Effect.gen(function* () {
			const {
				scope: { board, person },
			} = yield* DashboardAccess;
			const key = `${board.length}:${board}${person}`;
			return yield* Effect.acquireUseRelease(
				Effect.gen(function* () {
					const pending = arrivals.get(key);
					if (pending ? pending.count >= 8 : arrivals.size >= 128) return yield* unavailable();
					const entry = pending ?? { gate: Semaphore.makeUnsafe(1), count: 0 };
					arrivals.set(key, entry);
					entry.count++;
					return entry;
				}),
				(entry) => entry.gate.withPermit(action),
				(entry) =>
					Effect.sync(() => {
						entry.count--;
						if (entry.count === 0) arrivals.delete(key);
					}),
			);
		});
	}
	const prepare = (input: Registration, range?: DashboardRange) =>
		exclusive(
			Effect.gen(function* () {
				const access = yield* DashboardAccess;
				const binding = yield* access.load;
				if (!binding || !isDeepStrictEqual(binding, input.binding)) return yield* unavailable();
				const { person, tab, box, selected, now, details } = yield* inspect({ base: input.base, binding });
				// Historical requests override time only. Keep binding untouched so every
				// validation compares the original registration, including its cadence.
				const recipe = range ? { ...binding.recipe, minutes: range.minutes, refresh: 0 as const } : binding.recipe;
				if (range?.to != null && !dashboardRangeEnd(range.to, now)) return yield* unavailable();
				const window = yield* resolve({ ...binding, recipe }, range?.to ?? now);
				const lifetime = range ? rangeTtl : ttl;
				const plan: DashboardPlan = {
					...details,
					recipe,
					id: randomUUID(),
					timeoutMs,
					expiresAt: epochOf(now + lifetime),
				};
				prune(now, plan);
				if (grants.size >= 128 || Array.from(grants.values()).filter((g) => g.person === person).length >= 8)
					return yield* unavailable();
				const grant: Grant = {
					person,
					tab,
					box,
					selected,
					binding,
					plan,
					automatic: false,
					...(range ? { historicalTo: window.to } : {}),
					state: range ? "approved" : "prepared",
					busy: false,
					nextAt: now,
					remaining: recipe.refresh === 0 ? 1 : 3600 / recipe.refresh,
					deadline: performance.now() + lifetime,
					timer: expire(plan.id, lifetime),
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
	const verify = Effect.fnUntraced(function* (g: Grant, automatic = g.automatic) {
		const access = yield* DashboardAccess;
		if (!isDeepStrictEqual(yield* access.load, g.binding)) return yield* unavailable();
		const { plan } = g;
		if (automatic && !(yield* preference(plan.base, g.binding, plan.home))) return yield* unavailable();
		const { details, now } = yield* inspect({ base: plan.base, binding: g.binding });
		if (g.primary) prune(now, details, g);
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
	function sameVisit(g: Grant, primary: Grant) {
		return (
			g.box === primary.box &&
			g.plan.session === primary.plan.session &&
			g.plan.base === primary.plan.base &&
			g.plan.home === primary.plan.home &&
			isDeepStrictEqual(g.binding, primary.binding) &&
			isDeepStrictEqual(g.plan.bindings, primary.plan.bindings)
		);
	}
	const approve = Effect.fnUntraced(function* (plan: DashboardPlan, mode: "manual" | "exclusive" | "visit") {
		const automatic = mode !== "manual";
		const g = yield* lookup(plan.id);
		if (g.state !== "prepared") return yield* unavailable();
		if (!isDeepStrictEqual(g.plan, plan)) {
			destroy(g);
			return yield* unavailable();
		}
		const now = yield* verify(g, automatic).pipe(Effect.tapError(() => Effect.sync(() => destroy(g))));
		prune(now, plan);
		if (grants.get(plan.id) !== g || g.state !== "prepared") return yield* unavailable();
		if (automatic) {
			const leader = Array.from(grants.values()).find(
				(other) => other.primary === other && other.person === g.person && other.plan.board === plan.board,
			);
			if (leader && (mode !== "visit" || !sameVisit(g, leader))) {
				destroy(g);
				return yield* unavailable();
			}
			g.primary = leader ?? g;
			g.following = !!leader;
			if (leader) {
				g.nextAt = leader.nextAt;
				if (leader.box.cycle?.plan === leader.plan) g.remaining--;
			}
		}
		g.automatic = automatic;
		g.state = "approved";
		return { id: plan.id, following: !!g.following };
	});
	const follow = Effect.fnUntraced(function* (id: string) {
		const g = yield* lookup(id);
		if (!g.following || !g.primary || g.listener || g.state !== "approved") return yield* unavailable();
		// Subscribe before the asynchronous permission check so a fast cycle
		// cannot pass a waiting device. Only this call holds the promise, and
		// its payload never leaves the server without a fresh delivery check.
		const promoted = g.primary === g;
		const signal = Promise.withResolvers<Notice>();
		g.listener = { wake: signal.resolve };
		return yield* Effect.gen(function* () {
			let serverNow = epochOf(yield* verify(g));
			if (!g.primary || g.state !== "approved") return yield* unavailable();
			if (!promoted) {
				const notice = yield* Effect.promise(() => signal.promise);
				if (notice === "stop") return yield* unavailable();
				serverNow = epochOf(yield* verify(g));
				if (!g.primary || g.state !== "approved") return yield* unavailable();
				if (notice !== "promote") return { snapshot: notice, nextAt: epochOf(g.nextAt), serverNow };
			}
			if (g.primary !== g) return yield* unavailable();
			g.following = false;
			return { snapshot: null, nextAt: epochOf(g.nextAt), serverNow };
		}).pipe(
			Effect.onError((cause) =>
				Effect.sync(() => {
					if (g.state !== "paused") destroy(g, Cause.hasInterruptsOnly(cause));
				}),
			),
			Effect.ensuring(
				Effect.sync(() => {
					delete g.listener;
				}),
			),
		);
	});
	const refresh = Effect.fnUntraced(function* (id: string) {
		const g = yield* lookup(id);
		const now = yield* clock;
		if (g.following || g.busy || g.state !== "approved" || g.remaining <= 0 || now < g.nextAt)
			return yield* unavailable();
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
			if (g.historicalTo !== undefined && !dashboardRangeEnd(g.historicalTo, start)) return yield* unavailable();
			const window = yield* resolve({ ...g.binding, recipe: g.plan.recipe }, g.historicalTo ?? start);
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
			if (g.primary === g)
				for (const peer of grants.values()) {
					if (peer === g || peer.primary !== g) continue;
					// A late join can consume its first slot mid-cycle. The last paid
					// delivery is valid, but a successor's later dispatch is not.
					if (peer.remaining <= 0) {
						destroy(peer);
						continue;
					}
					peer.nextAt = g.nextAt;
					peer.remaining--;
				}
			const cycle: Cycle = {
				id: randomUUID(),
				plan,
				window,
				...(g.historicalTo === undefined ? {} : { historicalTo: g.historicalTo }),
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
			const snapshot = { createdAt: epochOf(delivered), window, panels };
			if (g.primary === g)
				for (const peer of grants.values()) if (peer !== g && peer.primary === g) notify(peer, snapshot);
			return snapshot;
		}).pipe(
			Effect.timeoutOrElse({ duration: timeoutMs, orElse: unavailable }),
			Effect.onError((cause) => Effect.sync(() => destroy(g, Cause.hasInterruptsOnly(cause)))),
		);
	});
	const range = Effect.fnUntraced(function* (input: DashboardRange) {
		const { id } = yield* prepare(input, input);
		const snapshot = yield* refresh(id);
		// The only capability delivered is for visibility checks and revocation.
		return { id, snapshot };
	});
	const pause = Effect.fnUntraced(function* (id: string) {
		const g = yield* lookup(id);
		if (g.busy || g.state !== "approved") destroy(g, true);
		else {
			g.state = "paused";
			detach(g, true);
		}
		return null;
	});
	const revoke = Effect.fnUntraced(function* (id: string) {
		destroy(yield* lookup(id), true);
		return null;
	});
	return {
		sources,
		range,
		presentation,
		tools,
		save,
		remove,
		load,
		prepare: (input: Registration) => arrival(prepare(input)),
		current,
		approve: (plan: DashboardPlan) => approve(plan, "manual").pipe(Effect.map(({ id }) => ({ id }))),
		approveAuto: (plan: DashboardPlan) =>
			exclusive(approve(plan, "exclusive")).pipe(Effect.map(({ id }) => ({ id }))),
		approveVisit: (plan: DashboardPlan) => arrival(exclusive(approve(plan, "visit"))),
		follow,
		auto,
		setAuto,
		hold,
		refresh,
		pause,
		revoke,
		proposals,
		clear: (board: BoardId) => {
			invalidate(board);
		},
	};
}
