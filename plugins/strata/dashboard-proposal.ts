// The board home can suggest a session, never read that session's draft or use its sources.
import { type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { PageConnection, useAction, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DashboardProposal } from "./contract.ts";
import type { DashboardAccess, DashboardOptions } from "./dashboard-view.tsx";
import { validRecipe } from "./source/dashboard-recipe.ts";

type Scope = Pick<DashboardOptions, "board" | "base"> & {
	home: string;
	session: boolean;
	watch?: boolean;
	latest?: boolean;
	access?: DashboardAccess;
};
type Reply = { key: string; version: number; proposal?: DashboardProposal; target?: SessionId; failed?: boolean };

// Only the non-sensitive routing hint is polled. Never fetch recipe contents on the project hold.
export function useDashboardSession(scope: Omit<Scope, "session">) {
	return useDashboardProposal({ ...scope, session: false });
}

export function useDashboardProposal({
	board: { workspace, thing },
	base,
	home,
	session,
	access,
	watch,
	latest,
}: Scope) {
	const { overlap } = useAction(access);
	const connection = useRegistry(PageConnection);
	const online = connection === undefined || connection === "connected";
	const read =
		session && access?.registerDashboardProposal && access.dismissDashboardProposal && access.dashboardProposal;

	const locate = !session && access?.dashboardSession;
	const key = (read || locate) && online ? JSON.stringify([workspace, thing, home, base, session, latest]) : undefined;
	const [reply, setReply] = useState<Reply>();
	const [version, recheck] = useState(0);
	if (reply && reply.key !== key) setReply(undefined);
	const current = reply?.key === key ? reply : undefined;
	const pending = !!key && current?.version !== version;
	// An invitation may arrive while the user is looking at an unconfigured board.
	useEffect(() => {
		if (!watch || !current || pending) return;
		const refresh = () => {
			if (!document.hidden) recheck((n) => n + 1);
		};
		const timer = window.setTimeout(refresh, 10000);
		window.addEventListener("focus", refresh);
		document.addEventListener("visibilitychange", refresh);
		return () => {
			clearTimeout(timer);
			window.removeEventListener("focus", refresh);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [current, watch, pending]);
	useEffect(() => {
		if (!key || !pending) return;
		const controller = new AbortController();
		const { signal } = controller;
		// A stalled private lookup must not block access to the evidence.
		const timer = window.setTimeout(() => {
			controller.abort();
			setReply({ key, version, failed: true });
		}, 4000);
		queueMicrotask(async () => {
			if (signal.aborted) return;
			const answer = await overlap(async (ctx): Promise<Reply> => {
				const request = withAbortSignal(signal, ctx);
				if (locate) return { key, version, target: (await locate({}, request)) ?? undefined };
				const offer = read && (await read({}, request));
				if (
					offer &&
					offer.board === thing &&
					offer.home === home &&
					offer.base === base &&
					offer.session === workspace &&
					offer.expiresAt > Date.now() &&
					validRecipe(offer.recipe)
				)
					return { key, version, proposal: offer };
				return { key, version };
			});
			if (!signal.aborted) setReply(answer.kind === "done" ? answer.value : { key, version, failed: true });
		});
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [key, version, pending, read, locate, base, home, workspace, thing, overlap]);
	return {
		proposal: current?.proposal,
		target: current?.target,
		failed: !!current?.failed || (!online && !!(locate || read)),
		initial: pending && !current,
		pending,
		refresh: () => recheck((n) => n + 1),
		forget: () => setReply((value) => (value && value.key === key ? { key, version } : value)),
	};
}

// A replacement invalidates the visit. It never populates an editor already in use.
export function useProposalGuard(
	access: DashboardAccess,
	proposal: DashboardProposal | undefined,
	online: boolean,
	inactive: boolean,
	lost: () => void,
) {
	const { overlap } = useAction(access);
	const latest = useRef(lost);
	useLayoutEffect(() => {
		latest.current = lost;
	});
	const read = access.dashboardProposal;
	useEffect(() => {
		if (!proposal || inactive) return;
		if (!online || !read) return latest.current();
		const controller = new AbortController();
		const { signal } = controller;
		const timer = window.setTimeout(() => latest.current(), Math.max(0, proposal.expiresAt - Date.now()));
		let next: number | undefined;
		let checking = false;
		const check = async () => {
			if (checking || signal.aborted || document.hidden) return;
			clearTimeout(next);
			checking = true;
			const reply = await overlap((ctx) => read({}, withAbortSignal(signal, ctx)));
			checking = false;
			if (signal.aborted) return;
			if (reply.kind !== "done" || reply.value?.id !== proposal.id || proposal.expiresAt <= Date.now())
				return latest.current();
			next = window.setTimeout(check, 10000);
		};
		document.addEventListener("visibilitychange", check);
		void check();
		return () => {
			document.removeEventListener("visibilitychange", check);
			clearTimeout(timer);
			clearTimeout(next);
			controller.abort();
		};
	}, [proposal, online, inactive, read, overlap]);
}
