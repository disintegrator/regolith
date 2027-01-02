// Catalog reads see only the running worker's report. Starting a cold worker is a separate, visible action.
import { type Context, sessionOf, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { useAction } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { waitForListing, wallClock } from "./dashboard-cycle.ts";
import { hintedSources } from "./dashboard-matching.ts";
import { useProposalGuard } from "./dashboard-proposal.ts";
import type { NamedSource } from "./dashboard-review.tsx";
import type { DashboardOptions } from "./dashboard-view.tsx";
import { useDashboardVisibility } from "./dashboard-visibility.ts";
import {
	type DashboardBinding,
	type DashboardRecipe,
	type DashboardPresentation,
	validBinding,
} from "./source/dashboard-recipe.ts";
import { datadogTool } from "./source/datadog-template.ts";

type Match = Omit<NamedSource, "alias">;
type Status =
	| "checking"
	| "advancedOnly"
	| "cold"
	| "noMatch"
	| "unknownSources"
	| "changed"
	| "proposalLost"
	| "disabled"
	| "enabled"
	| "disableFailed";
type Catalog = { status: Status; matches?: Match[]; sources?: NamedSource[] };
export type BoardConfig = DashboardOptions & {
	recipe: DashboardRecipe;
	presentation?: DashboardPresentation;
	saved?: DashboardBinding;
};

// Never replace a registered server with another matching tool, or infer a unique match from a partial report.
async function catalog(
	{ access, recipe, presentation }: Pick<BoardConfig, "access" | "recipe" | "presentation">,
	saved: DashboardBinding | undefined,
	ctx: Context,
): Promise<Catalog> {
	const rows = await access.dashboardSources({}, ctx);
	if (!rows.length) return { status: "cold" };
	if (new Set(rows.map((row) => row.id)).size !== rows.length) return { status: "unknownSources" };
	if (!saved && presentation?.sourceHints?.length) {
		const sources = await hintedSources(recipe, presentation, rows, (source) => {
			ctx.abortSignal?.throwIfAborted();
			return access.dashboardTools({ source }, ctx);
		});
		return sources ? { status: "disabled", sources } : { status: "noMatch" };
	}
	const matches: Match[] = [];
	const sources: NamedSource[] = [];
	for (const row of rows) {
		const registered = saved?.bindings.filter((item) => item.source === row.id);
		if (registered && !registered.length) continue;
		ctx.abortSignal?.throwIfAborted();
		const tools = await access.dashboardTools({ source: row.id }, ctx);
		if (!tools.length) return { status: "unknownSources" };
		if (registered) {
			for (const item of registered) {
				if (!tools.some((tool) => tool.name === item.tool && tool.fingerprint === item.fingerprint))
					return { status: "changed" };
				sources.push({ ...item, name: row.name });
			}
		} else {
			const available = tools.filter((tool) => tool.name === datadogTool);
			if (available.length > 1) return { status: "unknownSources" };
			if (available[0])
				matches.push({ source: row.id, name: row.name, tool: datadogTool, fingerprint: available[0].fingerprint });
		}
	}
	if (saved) return sources.length === saved.bindings.length ? { status: "disabled", sources } : { status: "changed" };
	return matches.length ? { status: "disabled", matches } : { status: "noMatch" };
}

export function useDashboardConnection(options: BoardConfig, root: RefObject<HTMLElement | null>, online: boolean) {
	const { access, base, board, recipe, presentation, clock = wallClock } = options;
	const [saved, register] = useState(options.saved);
	const proposal = saved ? undefined : options.proposal;
	const [{ status, matches, sources }, set] = useState<Catalog>({ status: "checking" });
	const [selected, select] = useState<NamedSource[]>([]);
	const [issue, notify] = useState<
		"enableFailed" | "saveError" | "dismissError" | "connectionFailed" | "interrupted"
	>();
	const { overlap } = useAction(access);
	const change = useAction(access);
	const lease = useRef<AbortController>(undefined);
	const operation = useRef<AbortController>(undefined);
	const release = useCallback(() => {
		lease.current?.abort();
		lease.current = undefined;
	}, []);
	const suspend = useCallback(() => {
		// Hiding during registration must not activate a later preference change on return.
		if (operation.current) {
			operation.current.abort();
			operation.current = undefined;
			notify("interrupted");
		}
		if (!lease.current) return;
		release();
		set((state) => (state.status === "enabled" ? state : { status: "cold" }));
	}, [release]);
	const visible = useDashboardVisibility(root, suspend);
	useLayoutEffect(
		() => () => {
			operation.current?.abort();
			release();
		},
		[release],
	);
	useLayoutEffect(() => {
		if (!online) suspend();
	}, [online, suspend]);
	useProposalGuard(access, proposal, online, change.pending || status === "proposalLost", () => {
		release();
		set({ status: "proposalLost" });
		options.onForget?.();
	});
	const { dashboardAuto, setDashboardAuto, holdDashboard, approveDashboardAuto } = access;
	useEffect(() => {
		if (status !== "checking" || !online) return;
		const controller = new AbortController();
		const { signal } = controller;
		queueMicrotask(async () => {
			if (signal.aborted) return;
			if (
				!recipe.refresh ||
				!dashboardAuto ||
				!setDashboardAuto ||
				!holdDashboard ||
				(!approveDashboardAuto && !(access.approveDashboardVisit && access.followDashboard)) ||
				(!saved && presentation && !access.registerDashboardProposalWithViews) ||
				(!saved &&
					recipe.panels.some(
						(panel) =>
							panel.query.kind !== "datadog" &&
							!presentation?.sourceHints?.some((hint) => hint.alias === panel.source),
					))
			)
				return set({ status: "advancedOnly" });
			const result = await overlap(async (ctx): Promise<Catalog> => {
				const request = withAbortSignal(signal, ctx);
				if (saved && (await dashboardAuto({ base }, request))) return { status: "enabled" };
				signal.throwIfAborted();
				return catalog({ access, recipe, presentation }, saved, request);
			});
			if (!signal.aborted) set(result.kind === "done" ? result.value : { status: "unknownSources" });
		});
		return () => controller.abort();
	}, [
		access,
		status,
		base,
		online,
		recipe,
		presentation,
		saved,
		dashboardAuto,
		setDashboardAuto,
		holdDashboard,
		approveDashboardAuto,
		overlap,
	]);

	const aliases = [...new Set(recipe.panels.map((panel) => panel.source))];
	const unique = matches?.length === 1 ? matches[0] : undefined;
	const choices = sources ?? (unique ? aliases.map((alias) => ({ alias, ...unique })) : selected);
	const binding: DashboardBinding = saved ?? {
		session: sessionOf(board.workspace),
		recipe,
		bindings: choices.map(({ alias, source, tool, fingerprint }) => ({ alias, source, tool, fingerprint })),
	};
	const ready = (status === "disabled" || (status === "cold" && !!saved)) && validBinding(binding);
	const choose = (alias: string, id: string) => {
		const match = matches?.find((item) => item.source === id);
		if (match) select((old) => [...old.filter((item) => item.alias !== alias), { alias, ...match }]);
	};
	const retry = () => {
		release();
		notify(undefined);
		select([]);
		set({ status: "checking" });
	};

	// Wait for metadata only. No prepare, tool call or automatic retry of a failed operation here.
	const connect = async (ctx: Context) => {
		if (!holdDashboard || !visible() || lease.current) return false;
		const controller = new AbortController();
		const { signal } = controller;
		lease.current = controller;
		const fail = () => {
			if (signal.aborted) return;
			suspend();
			notify("connectionFailed");
		};
		void overlap((call) => holdDashboard({ base, automatic: false }, withAbortSignal(signal, call))).then(fail);
		const expire = clock.schedule(fail, 15000);
		try {
			while (visible() && !signal.aborted) {
				const answer = await catalog(options, saved, withAbortSignal(signal, ctx));
				if (signal.aborted) return false;
				if (answer.status !== "cold") {
					set(answer);
					if (answer.status !== "disabled") release();
					return answer.status === "disabled";
				}
				await waitForListing(clock, signal);
			}
			return false;
		} finally {
			expire();
		}
	};
	const start = async () => {
		if (saved || !online || status !== "cold") return;
		notify(undefined);
		const answer = await change.run(connect);
		if (answer.kind === "failed") {
			release();
			notify("connectionFailed");
		}
	};
	const enable = async () => {
		if (!setDashboardAuto || !online || !ready || !visible() || change.pending || operation.current) return;
		const request = new AbortController();
		operation.current = request;
		notify(undefined);
		let stored = !!saved;
		const answer = await change.run(async (ctx) => {
			const call = withAbortSignal(request.signal, ctx);
			if (status === "cold" && !(await connect(call))) return false;
			if (!stored) {
				if (!proposal || proposal.expiresAt <= clock.now()) return false;
				const input = { base, id: proposal.id, binding, trustReadOnly: true };
				if (presentation) {
					if (!access.registerDashboardProposalWithViews) return false;
					await access.registerDashboardProposalWithViews({ ...input, presentation }, call);
				} else {
					if (!access.registerDashboardProposal) return false;
					await access.registerDashboardProposal(input, call);
				}
				if (request.signal.aborted) return false;
				stored = true;
				// The saved choice is now fixed even if the separate opt-in fails.
				register(binding);
				select([]);
				set({ status: "disabled", sources: choices });
				options.onForget?.();
			}
			if (!visible() || request.signal.aborted) return false;
			await setDashboardAuto({ base, binding, enabled: true }, call);
			return true;
		});
		if (request.signal.aborted || answer.kind === "busy") return;
		operation.current = undefined;
		if (answer.kind === "done" && answer.value) set({ status: "enabled" });
		else {
			release();
			notify(stored ? "enableFailed" : "saveError");
		}
	};
	const disable = async () => {
		if (!saved || !setDashboardAuto || !online) return;
		release();
		notify(undefined);
		set({ status: "disableFailed" });
		const result = await change.run((ctx) => setDashboardAuto({ base, binding: saved, enabled: false }, ctx));
		if (result.kind === "done") retry();
	};
	const dismiss = async () => {
		const remove = access.dismissDashboardProposal;
		if (!remove || !proposal) return;
		const result = await change.run((ctx) => remove({ id: proposal.id }, ctx));
		if (result.kind === "done") {
			options.onForget?.();
			options.onBack?.();
		} else notify("dismissError");
	};
	return {
		status,
		matches,
		choices,
		aliases,
		choose,
		binding,
		saved,
		proposal,
		ready,
		issue,
		pending: change.pending,
		start,
		enable,
		disable,
		dismiss,
		release,
		retry,
	};
}
