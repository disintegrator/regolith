// A saved recipe alone never grants access. Every automatic visit needs fresh server approval.
import { isChordError, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { messageOf, useAction, useSheet } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { DashboardPlan, DashboardRange, DashboardResult } from "./contract.ts";
import { cycles, type Destination, type Example, example } from "./dashboard-review.tsx";
import type { DashboardOptions } from "./dashboard-view.tsx";
import { useDashboardVisibility } from "./dashboard-visibility.ts";
import { messages } from "./messages.ts";
import { dashboardRangeEnd } from "./source/dashboard-args.ts";
import type { DashboardBinding } from "./source/dashboard-recipe.ts";

export type DashboardClock = { now: () => number; schedule: (callback: () => void, ms: number) => () => void };
export const wallClock: DashboardClock = {
	now: Date.now,
	schedule: (fn, ms) => {
		const id = window.setTimeout(fn, ms);
		return () => clearTimeout(id);
	},
};

// Between catalog checks only. A hidden pane must not leave a pending scheduler entry.
export function waitForListing(clock: DashboardClock, signal: AbortSignal) {
	return wait(clock, signal, 250);
}
function wait(clock: DashboardClock, signal: AbortSignal, delay: number) {
	if (signal.aborted) return Promise.resolve();
	return new Promise<void>((resolve) => {
		const cancel = clock.schedule(() => {
			signal.removeEventListener("abort", finish);
			resolve();
		}, delay);
		function finish() {
			cancel();
			resolve();
		}
		signal.addEventListener("abort", finish, { once: true });
	});
}

function failure(error: unknown) {
	const reason = isChordError(error, "invalid") ? messageOf(error) : undefined;
	if (reason?.namespace === messages.namespace) {
		const { key } = reason;
		if (
			key === "dashboardEmpty" ||
			key === "dashboardTool" ||
			key === "dashboardReply" ||
			key === "dashboardUnavailable"
		)
			return key;
	}
	return "failed" as const;
}
type Issue = ReturnType<typeof failure> | "hidden" | "expired" | "lost" | "stopped" | "invalid" | "offline";
type Phase = "preparing" | "review" | "reading" | "live" | "paused" | "once" | "history";
type Selection = Pick<DashboardRange, "minutes" | "to">;
type Snapshot = {
	waiting?: "following" | "waiting";
	range?: Selection;
	phase?: Phase;
	issue?: Issue;
	plan?: DashboardPlan;
	result?: DashboardResult;
	expanded?: Example;
};
type Visit = {
	automatic: boolean;
	range?: Selection;
	receipt?: string;
	phase: Phase;
	controller: AbortController;
	plan?: DashboardPlan;
	result?: DashboardResult;
	expire?: () => void;
	next?: () => void;
	nextAt?: number;
	localExpiry?: number;
	monitor?: () => void;
	checking?: AbortController;
	following?: AbortController;
	remaining: number;
};
function cancelCheck(visit: Visit) {
	visit.monitor?.();
	visit.checking?.abort();
	visit.checking = undefined;
}
// Storage and RPC may order object properties differently. Panel order and query strings must remain exact.
function recipeValue(recipe: DashboardBinding["recipe"]) {
	return JSON.stringify(recipe, (_key, value: unknown) => {
		if (!value || typeof value !== "object" || Array.isArray(value)) return value;
		return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
	});
}

function matches(plan: DashboardPlan, binding: DashboardBinding, board: string, place: Destination) {
	return (
		plan.board === board &&
		plan.base === place.base &&
		plan.home === place.home &&
		plan.session === binding.session &&
		plan.timeoutMs === 30000 &&
		recipeValue(plan.recipe) === recipeValue(binding.recipe) &&
		plan.bindings.length === binding.bindings.length &&
		plan.bindings.every((source, i) => {
			const expected = binding.bindings[i]!;
			return (
				source.alias === expected.alias &&
				source.source === expected.source &&
				source.tool === expected.tool &&
				source.fingerprint === expected.fingerprint
			);
		})
	);
}

function matchesResult(result: DashboardResult, plan: DashboardPlan) {
	return (
		result.panels.length === plan.recipe.panels.length &&
		result.panels.every((p, i) => p.id === plan.recipe.panels[i]?.id) &&
		result.window.to - result.window.from === plan.recipe.minutes * 60000 &&
		result.window.to % 60000 === 0 &&
		result.window.to <= result.createdAt &&
		result.createdAt - result.window.to < 180000
	);
}

export function useDashboardCycle(
	{ access, board, clock = wallClock }: DashboardOptions,
	place: Destination,
	root: RefObject<HTMLElement | null>,
	online: boolean,
	optedIn?: DashboardBinding,
) {
	const { overlap } = useAction(access);
	const latest = useRef({ overlap, access });
	useLayoutEffect(() => {
		latest.current = { overlap, access };
	});
	const active = useRef<Visit>(undefined);
	// Only suspension or normal expiry rearms an automatic visit. A stop, pause, denial or
	// failure stays stopped across visibility changes, until an explicit resume.
	const armedAt = useRef<number>(undefined);
	const previous = useRef<DashboardBinding>(undefined);
	const [state, show] = useState<Snapshot>({});
	const { open, close, isOpen } = useSheet();
	const revoking = useRef<Promise<unknown>>(undefined);
	const revoke = useCallback((id: string) => {
		const { overlap: call, access: api } = latest.current;
		revoking.current = call((ctx) => api.revokeDashboard({ id }, ctx));
	}, []);
	const release = useCallback(
		(issue?: Issue) => {
			const visit = active.current;
			if (!visit) return;
			active.current = undefined;
			cancelCheck(visit);
			visit.next?.();
			visit.expire?.();
			visit.following?.abort();
			visit.controller.abort();
			const id = visit.plan?.id ?? visit.receipt;
			if (id) revoke(id);
			if (visit.phase === "review" && isOpen("access")) close();
			show(visit.range && issue && issue !== "hidden" ? { issue, phase: "paused", range: visit.range } : { issue });
		},
		[close, isOpen, revoke],
	);
	const stop = useCallback(
		(issue?: Issue) => {
			armedAt.current = undefined;
			if (!active.current && !issue) show({});
			else release(issue);
		},
		[release],
	);
	const suspend = useCallback(() => {
		const visit = active.current;
		if (!visit) return;
		armedAt.current = visit.automatic && visit.phase !== "paused" ? 0 : undefined;
		release("hidden");
		if (visit.automatic && visit.phase === "paused") show({ phase: "paused" });
	}, [release]);
	const visible = useDashboardVisibility(root, suspend);
	const expire = (visit: Visit) => {
		if (active.current !== visit) return;
		if (visit.automatic && visit.phase === "live") {
			armedAt.current = visit.nextAt ?? 0;
			release();
		} else stop("expired");
	};
	const valid = (visit: Visit) => {
		if (active.current !== visit) return false;
		if (!visible()) {
			suspend();
			return false;
		}
		if (visit.plan && clock.now() >= (visit.localExpiry ?? visit.plan.expiresAt)) {
			expire(visit);
			return false;
		}
		return true;
	};
	// Access checks never dispatch a tool. Invalidate their replies before changing phase.
	const check = async (visit: Visit) => {
		const id = visit.plan?.id ?? visit.receipt;
		if (!valid(visit) || !id) return false;
		const request = new AbortController();
		visit.checking = request;
		const { overlap: call, access: api } = latest.current;
		const response = await call((ctx) => api.dashboardCurrent({ id }, withAbortSignal(request.signal, ctx)));
		if (request.signal.aborted || !valid(visit)) return false;
		if (response.kind === "failed" || !response.value) {
			stop("lost");
			return false;
		}
		visit.monitor = clock.schedule(() => void check(visit), 1000);
		return true;
	};
	const refresh = async (visit: Visit, plan: DashboardPlan) => {
		if (!valid(visit) || visit.remaining <= 0) return;
		// Keep checking access to the prior result even while its replacement is in flight.
		visit.phase = "reading";
		visit.remaining--;
		show({ phase: visit.phase, result: visit.result, plan });
		const { overlap: call, access: api } = latest.current;
		const response = await call(async (ctx) => {
			try {
				return await api.refreshDashboard({ id: plan.id }, withAbortSignal(visit.controller.signal, ctx));
			} catch (error) {
				return failure(error);
			}
		});
		if (!valid(visit)) return;
		if (response.kind === "failed") return stop("failed");
		const result = response.value;
		if (typeof result === "string") return stop(result);
		if (!matchesResult(result, plan)) return stop("dashboardReply");
		cancelCheck(visit);
		if (!(await check(visit)) || !valid(visit)) return;
		visit.result = result;
		visit.phase = plan.recipe.refresh ? "live" : "once";
		show({ phase: visit.phase, result, plan });
		// Delay from completion, not from a fixed interval. A suspended tab has no backlog to replay.
		scheduleRefresh(visit, plan, clock.now() + plan.recipe.refresh * 1000);
	};
	const scheduleRefresh = (visit: Visit, plan: DashboardPlan, nextAt: number) => {
		visit.nextAt = nextAt;
		if (!plan.recipe.refresh || visit.remaining <= 0) return;
		const run = () => {
			if (visit.phase !== "live" || !valid(visit)) return;
			const delay = nextAt - clock.now();
			if (delay > 0) visit.next = clock.schedule(run, delay);
			// Renew before a new read that could run past the remaining grant time.
			else if (visit.automatic && clock.now() + plan.timeoutMs >= (visit.localExpiry ?? plan.expiresAt))
				expire(visit);
			else void refresh(visit, plan);
		};
		run();
	};
	// Exactly one outstanding wait per follower. A delivery never schedules a source
	// read: only the server's explicit null handoff transfers the next deadline.
	const follow = async (visit: Visit, plan: DashboardPlan) => {
		const controller = new AbortController();
		visit.following = controller;
		visit.phase = "live";
		show({ phase: "live", waiting: "following", plan });
		const current = () => visit.phase === "live" && !controller.signal.aborted && valid(visit);
		if (!(await check(visit))) return;
		let previousDue = 0;
		while (current()) {
			const {
				access: { followDashboard },
				overlap: call,
			} = latest.current;
			if (!followDashboard) return stop("lost");
			const reply = await call(async (ctx) => {
				try {
					return await followDashboard({ id: plan.id }, withAbortSignal(controller.signal, ctx));
				} catch (error) {
					return failure(error);
				}
			});
			if (!current()) return;
			if (reply.kind !== "done") return stop("failed");
			if (typeof reply.value === "string") return stop(reply.value);
			const { snapshot, nextAt, serverNow } = reply.value;
			if (
				!Number.isSafeInteger(serverNow) ||
				serverNow < 0 ||
				serverNow >= plan.expiresAt ||
				!Number.isSafeInteger(nextAt) ||
				nextAt < previousDue ||
				nextAt > serverNow + plan.recipe.refresh * 1000
			)
				return stop("dashboardReply");
			if (
				snapshot !== null &&
				(!matchesResult(snapshot, plan) ||
					snapshot.createdAt > serverNow ||
					(visit.result && snapshot.createdAt <= visit.result.createdAt) ||
					nextAt < snapshot.createdAt)
			)
				return stop("dashboardReply");
			// Convert both server deadlines to this screen's clock. A laptop running
			// ahead must not read early, and one running behind must still renew.
			const now = clock.now();
			const due = now + Math.max(0, nextAt - serverNow);
			previousDue = nextAt;
			if (visit.localExpiry === undefined) {
				visit.localExpiry = now + (plan.expiresAt - serverNow);
				visit.expire?.();
				visit.expire = clock.schedule(() => expire(visit), plan.expiresAt - serverNow);
			}
			cancelCheck(visit);
			if (!(await check(visit)) || !current()) return;
			if (snapshot === null) {
				visit.following = undefined;
				if (!visit.result) show({ phase: "live", waiting: "waiting", plan });
				return scheduleRefresh(visit, plan, due);
			}
			visit.nextAt = due;
			visit.remaining--;
			visit.result = snapshot;
			show({ phase: "live", result: snapshot, plan });
		}
	};
	const activate = async (visit: Visit) => {
		if (!visit.plan || !valid(visit)) return;
		const { plan } = visit;
		cancelCheck(visit);
		visit.phase = "reading";
		show({ phase: visit.phase, plan });
		if (!visit.automatic) close();
		const { access: api, overlap: call } = latest.current;
		if (visit.automatic && api.approveDashboardVisit && api.followDashboard) {
			const authorize = api.approveDashboardVisit;
			const receipt = await call((ctx) => authorize({ plan }, withAbortSignal(visit.controller.signal, ctx)));
			if (!valid(visit)) return;
			if (receipt.kind !== "done" || receipt.value.id !== plan.id || typeof receipt.value.following !== "boolean")
				return stop("lost");
			if (receipt.value.following) return follow(visit, plan);
			return refresh(visit, plan);
		}
		const authorize = visit.automatic ? api.approveDashboardAuto : api.approveDashboard;
		if (!authorize) return stop("lost");
		const receipt = await call((ctx) => authorize({ plan }, withAbortSignal(visit.controller.signal, ctx)));
		if (!valid(visit)) return;
		if (receipt.kind !== "done" || receipt.value.id !== plan.id) return stop("lost");
		await refresh(visit, plan);
	};
	const approve = async () => {
		const visit = active.current;
		if (visit?.phase === "review" && !visit.automatic) await activate(visit);
	};
	// The lease is held by the visible visit, never by a durable preference. While a cold worker
	// connects, wait only for its source listing; never retry a preparation, approval or read.
	const connect = async (visit: Visit, binding: DashboardBinding) => {
		const { dashboardAuto, holdDashboard } = access;
		if (!holdDashboard) return false;
		const { signal } = visit.controller;
		const base = place.base;
		// Finish retiring our last visit before requesting a new role.
		await revoking.current;
		if (!valid(visit)) return false;
		if (visit.automatic) {
			if (
				!binding.recipe.refresh ||
				!dashboardAuto ||
				(!access.approveDashboardAuto && !(access.approveDashboardVisit && access.followDashboard))
			)
				return false;
			const allowed = await overlap((ctx) => dashboardAuto({ base }, withAbortSignal(signal, ctx)));
			if (!valid(visit) || allowed.kind !== "done" || !allowed.value) return false;
		} else if (!visit.range) return false;
		void overlap((ctx) => holdDashboard({ base, automatic: visit.automatic }, withAbortSignal(signal, ctx))).then(
			() => {
				if (active.current === visit) stop("lost");
			},
		);
		visit.expire = clock.schedule(() => {
			if (active.current === visit) stop("dashboardUnavailable");
		}, 15000);
		while (valid(visit)) {
			const sources = await overlap((ctx) => access.dashboardSources({}, withAbortSignal(signal, ctx)));
			if (!valid(visit) || sources.kind !== "done") return false;
			if (binding.bindings.every(({ source }) => sources.value.some(({ id }) => id === source))) {
				visit.expire();
				return true;
			}
			await waitForListing(clock, signal);
		}
		return false;
	};
	const prepare = async (binding: DashboardBinding, automatic: boolean, notBefore = 0) => {
		if (!online || (active.current && active.current.phase !== "paused")) return;
		stop();
		const visit: Visit = {
			automatic,
			controller: new AbortController(),
			phase: "preparing",
			remaining: cycles(binding.recipe.refresh),
		};
		active.current = visit;
		if (!valid(visit)) return;
		show({ phase: visit.phase });
		if (automatic) {
			// A grant can expire between two scheduled reads. Renewal must not shorten the cadence.
			const delay = notBefore - clock.now();
			if (delay > 0) await wait(clock, visit.controller.signal, delay);
			if (!valid(visit)) return;
			const connected = await connect(visit, binding);
			if (!valid(visit)) return;
			if (!connected) return stop("lost");
		}
		// Let an abandoned preparation return its ticket for revocation. It grants no permission.
		const reply = await overlap((ctx) => access.prepareDashboard({ base: place.base, binding }, ctx));
		if (!valid(visit)) {
			if (reply.kind === "done") revoke(reply.value.id);
			return;
		}
		if (reply.kind !== "done") return stop("dashboardUnavailable");
		const plan = reply.value;
		visit.plan = plan;
		if (!matches(plan, binding, board.thing, place)) return stop("lost");
		if (!valid(visit)) return;
		const expanded = example(binding, clock.now());
		if (!expanded) return stop("invalid");
		visit.expire = clock.schedule(() => expire(visit), plan.expiresAt - clock.now());
		if (!(await check(visit)) || !valid(visit)) return;
		if (automatic) return activate(visit);
		visit.phase = "review";
		show({ phase: visit.phase, plan, expanded });
		open("access", {
			ended: () => {
				if (active.current === visit && visit.phase === "review") stop();
			},
		});
	};
	// An explicit selection replaces the live visit, never its binding or preference. This receipt
	// can only monitor/discard the delivered range; it is never passed to refreshDashboard.
	const readRange = async (binding: DashboardBinding, minutes: Selection["minutes"], to: Selection["to"]) => {
		if (!online || !visible()) return;
		stop();
		const range = { minutes, to };
		const visit: Visit = {
			range,
			automatic: false,
			controller: new AbortController(),
			phase: "reading",
			remaining: 0,
		};
		active.current = visit;
		show({ phase: visit.phase, range });
		const { readDashboardRange } = access;
		if (
			!readDashboardRange ||
			![15, 30, 60].includes(minutes) ||
			(to !== null && (!dashboardRangeEnd(to, clock.now()) || to < minutes * 60000))
		)
			return stop("invalid");
		const connected = await connect(visit, binding);
		if (!valid(visit)) return;
		if (!connected) return stop("lost");
		// Bound local display even if the server's access monitor stalls. The server's
		// five-minute receipt starts no earlier than this call.
		visit.expire = clock.schedule(() => expire(visit), 300000);
		const response = await overlap(async (ctx) => {
			try {
				return await readDashboardRange(
					{ base: place.base, binding, minutes, to },
					withAbortSignal(visit.controller.signal, ctx),
				);
			} catch (error) {
				return failure(error);
			}
		});
		if (!valid(visit)) {
			if (response.kind === "done" && typeof response.value !== "string") revoke(response.value.id);
			return;
		}
		if (response.kind !== "done") return stop("failed");
		if (typeof response.value === "string") return stop(response.value);
		const { id, snapshot } = response.value;
		visit.receipt = id;
		const { window, panels } = snapshot;
		if (
			panels.length !== binding.recipe.panels.length ||
			panels.some((p, i) => p.id !== binding.recipe.panels[i]?.id) ||
			window.to - window.from !== minutes * 60000 ||
			window.to % 60000 !== 0 ||
			window.to > snapshot.createdAt ||
			(to === null ? snapshot.createdAt - window.to >= 180000 : window.to !== to)
		)
			return stop("dashboardReply");
		if (!(await check(visit)) || !valid(visit)) return;
		visit.phase = "history";
		show({ phase: visit.phase, range, result: snapshot });
	};
	const review = async (binding: DashboardBinding) => {
		if (!optedIn) await prepare(binding, false);
	};
	const resume = async () => {
		if (!optedIn || !online || !visible()) return;
		if (active.current?.range) stop();
		await prepare(optedIn, true);
	};
	useLayoutEffect(() => {
		if (previous.current !== optedIn) {
			previous.current = optedIn;
			stop();
			show({});
			armedAt.current = optedIn ? 0 : undefined;
		}
	}, [optedIn, stop]);
	useLayoutEffect(() => {
		if (!online) {
			if (active.current) stop("offline");
			return;
		}
		if (armedAt.current !== undefined && optedIn && !active.current && visible())
			void prepare(optedIn, true, armedAt.current);
	});
	const hold = async () => {
		const visit = active.current;
		if (!visit?.plan || !valid(visit)) return;
		if (visit.phase === "reading") return stop("stopped");
		if (visit.phase !== "live") return;
		visit.phase = "paused";
		visit.next?.();
		const { plan } = visit;
		show({ phase: visit.phase, result: visit.result, plan });
		const reply = await overlap((ctx) =>
			access.pauseDashboard({ id: plan.id }, withAbortSignal(visit.controller.signal, ctx)),
		);
		if (!valid(visit)) return;
		if (reply.kind === "failed") return stop("lost");
		// Aborting a wait before the server pauses would revoke the grant and
		// invalidate the result the person wants to inspect.
		visit.following?.abort();
		visit.following = undefined;
		cancelCheck(visit);
		await check(visit);
	};
	return { state, review, approve, hold, stop, resume, readRange, reviewing: isOpen("access") };
}
