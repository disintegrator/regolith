// A visit is one reviewed grant. Neither a remount, a newly visible pane nor a saved recipe can start it.
import { isChordError, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { messageOf, useAction, useSheet } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { DashboardPlan, DashboardResult } from "./contract.ts";
import { cycles, type Destination, type Example, example } from "./dashboard-review.tsx";
import type { DashboardOptions } from "./dashboard-view.tsx";
import { messages } from "./messages.ts";
import type { DashboardBinding } from "./source/dashboard-recipe.ts";

export type DashboardClock = { now: () => number; schedule: (callback: () => void, ms: number) => () => void };
export const wallClock: DashboardClock = {
	now: Date.now,
	schedule: (fn, ms) => {
		const id = window.setTimeout(fn, ms);
		return () => clearTimeout(id);
	},
};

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
type Phase = "preparing" | "review" | "reading" | "live" | "paused" | "once";
type Snapshot = { phase?: Phase; issue?: Issue; plan?: DashboardPlan; result?: DashboardResult; expanded?: Example };
type Visit = {
	phase: Phase;
	controller: AbortController;
	plan?: DashboardPlan;
	result?: DashboardResult;
	expire?: () => void;
	next?: () => void;
	monitor?: () => void;
	checking?: AbortController;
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

export function useDashboardCycle(
	{ access, board, clock = wallClock }: DashboardOptions,
	place: Destination,
	root: RefObject<HTMLElement | null>,
	online: boolean,
) {
	const { overlap } = useAction(access);
	const latest = useRef({ overlap, access });
	useLayoutEffect(() => {
		latest.current = { overlap, access };
	});
	const active = useRef<Visit>(undefined);
	const [state, show] = useState<Snapshot>({});
	const { open, close, isOpen } = useSheet();
	const revoke = useCallback((id: string) => {
		const { overlap: call, access: api } = latest.current;
		void call((ctx) => api.revokeDashboard({ id }, ctx));
	}, []);
	const stop = useCallback(
		(issue?: Issue) => {
			const visit = active.current;
			if (!visit) return;
			active.current = undefined;
			cancelCheck(visit);
			visit.next?.();
			visit.expire?.();
			visit.controller.abort();
			if (visit.plan) revoke(visit.plan.id);
			if (visit.phase === "review" && isOpen("access")) close();
			show({ issue });
		},
		[close, isOpen, revoke],
	);
	const visible = useRef(true);
	useLayoutEffect(() => {
		const target = root.current;
		if (!target) return;
		const hide = () => stop("hidden");
		const check = () => {
			if (document.hidden || document.visibilityState !== "visible") hide();
		};
		const observer = new IntersectionObserver((entries) => {
			for (const entry of entries) {
				visible.current = entry.isIntersecting;
				if (!entry.isIntersecting) hide();
			}
		});
		observer.observe(target);
		document.addEventListener("visibilitychange", check);
		window.addEventListener("pagehide", hide);
		return () => {
			observer.disconnect();
			document.removeEventListener("visibilitychange", check);
			window.removeEventListener("pagehide", hide);
			stop();
		};
	}, [root, stop]);
	useLayoutEffect(() => {
		if (!online) stop("offline");
	}, [online, stop]);
	const valid = (visit: Visit) => {
		if (active.current !== visit) return false;
		if (
			!visible.current ||
			document.hidden ||
			document.visibilityState !== "visible" ||
			!root.current?.checkVisibility({ visibilityProperty: true })
		) {
			stop("hidden");
			return false;
		}
		if (visit.plan && clock.now() >= visit.plan.expiresAt) {
			stop("expired");
			return false;
		}
		return true;
	};
	// Access checks never dispatch a tool. Invalidate their replies before changing phase.
	const check = async (visit: Visit) => {
		if (!valid(visit) || !visit.plan) return false;
		const request = new AbortController();
		visit.checking = request;
		const { id } = visit.plan;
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
		if (
			result.panels.length !== plan.recipe.panels.length ||
			result.panels.some((p, i) => p.id !== plan.recipe.panels[i]?.id) ||
			result.window.to - result.window.from !== plan.recipe.minutes * 60000 ||
			result.window.to % 60000 !== 0
		)
			return stop("dashboardReply");
		cancelCheck(visit);
		if (!(await check(visit)) || !valid(visit)) return;
		visit.result = result;
		visit.phase = plan.recipe.refresh ? "live" : "once";
		show({ phase: visit.phase, result, plan });
		// Delay from completion, not from a fixed interval. A suspended tab has no backlog to replay.
		if (plan.recipe.refresh && visit.remaining > 0)
			visit.next = clock.schedule(() => {
				if (visit.phase === "live") void refresh(visit, plan);
			}, plan.recipe.refresh * 1000);
	};
	const approve = async () => {
		const visit = active.current;
		if (!visit?.plan || visit.phase !== "review" || !valid(visit)) return;
		const { plan } = visit;
		cancelCheck(visit);
		visit.phase = "reading";
		show({ phase: visit.phase, plan });
		close();
		const receipt = await overlap((ctx) =>
			access.approveDashboard({ plan }, withAbortSignal(visit.controller.signal, ctx)),
		);
		if (!valid(visit)) return;
		if (receipt.kind !== "done" || receipt.value.id !== plan.id) return stop("lost");
		await refresh(visit, plan);
	};
	const review = async (binding: DashboardBinding) => {
		if (!online || (active.current && active.current.phase !== "paused")) return;
		stop();
		const visit: Visit = {
			controller: new AbortController(),
			phase: "preparing",
			remaining: cycles(binding.recipe.refresh),
		};
		active.current = visit;
		if (!valid(visit)) return;
		show({ phase: visit.phase });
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
		visit.expire = clock.schedule(() => {
			if (active.current === visit) stop("expired");
		}, plan.expiresAt - clock.now());
		if (!(await check(visit)) || !valid(visit)) return;
		visit.phase = "review";
		show({ phase: visit.phase, plan, expanded });
		open("access", {
			ended: () => {
				if (active.current === visit && visit.phase === "review") stop();
			},
		});
	};
	const hold = async () => {
		const visit = active.current;
		if (!visit?.plan || !valid(visit)) return;
		if (visit.phase === "reading") return stop("stopped");
		if (visit.phase !== "live") return;
		visit.phase = "paused";
		visit.next?.();
		cancelCheck(visit);
		const { plan } = visit;
		show({ phase: visit.phase, result: visit.result, plan });
		const reply = await overlap((ctx) =>
			access.pauseDashboard({ id: plan.id }, withAbortSignal(visit.controller.signal, ctx)),
		);
		if (!valid(visit)) return;
		if (reply.kind === "failed") return stop("lost");
		await check(visit);
	};
	return { state, review, approve, hold, stop, reviewing: isOpen("access") };
}
