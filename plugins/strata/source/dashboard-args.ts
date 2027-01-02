// Browser, server and worker share the same expansion. The worker never executes a supplied JSON string.
import { epochOf } from "@earendil-works/pi-roam/v1";
import type { Interval } from "../model.ts";
import {
	dashboardLimits,
	type DashboardFilter,
	type DashboardPanel,
	type DashboardRecipe,
	safeText,
	validPanel,
} from "./dashboard-recipe.ts";

const { stepMs } = dashboardLimits;
export const argumentBytes = 16384;

export function dashboardWindow(minutes: DashboardRecipe["minutes"], now: number): Interval {
	if (
		![15, 30, 60].includes(minutes) ||
		!Number.isSafeInteger(now) ||
		now < minutes * stepMs ||
		now > 8640000000000000
	)
		throw new Error("Invalid dashboard window.");
	const to = Math.floor(now / stepMs) * stepMs;
	return { from: epochOf(to - minutes * stepMs), to: epochOf(to) };
}

export function dashboardSlots({ from, to }: Interval) {
	const slots = (to - from) / stepMs;
	if (
		!Number.isSafeInteger(from) ||
		!Number.isSafeInteger(to) ||
		from < 0 ||
		to > 8640000000000000 ||
		from % stepMs !== 0 ||
		![15, 30, 60].includes(slots)
	)
		throw new Error("Invalid dashboard window.");
	return slots;
}

// The end, not the beginning, must be within 30 days of the last complete minute.
export function dashboardRangeEnd(to: number, now: number) {
	const latest = Math.floor(now / stepMs) * stepMs;
	return (
		Number.isSafeInteger(now) &&
		now <= 8640000000000000 &&
		Number.isSafeInteger(to) &&
		to >= 0 &&
		to % stepMs === 0 &&
		to <= latest &&
		to >= latest - 30 * 86400000
	);
}

// An ordinary one-shot recipe is still a rolling request. Only an explicit server range claim
// pins a different end, and then only on the one-shot recipe derived for that claim.
export function dashboardClaimWindow(
	recipe: Pick<DashboardRecipe, "minutes" | "refresh">,
	window: Interval,
	historicalTo: number | null,
	now: number,
) {
	return (
		dashboardSlots(window) === recipe.minutes &&
		window.to <= now &&
		(historicalTo === null
			? now - window.to < 180000
			: recipe.refresh === 0 && historicalTo === window.to && dashboardRangeEnd(historicalTo, now))
	);
}

export function dashboardArgs(
	panel: DashboardPanel,
	window: Interval,
	filters: readonly DashboardFilter[],
): Record<string, unknown> {
	try {
		if (!validPanel(panel, filters)) throw new Error();
		dashboardSlots(window);
		const { from, to } = window;
		const fromIso = new Date(from).toISOString(),
			toIso = new Date(to).toISOString();
		const variables = new Map(filters.map(({ name, value }) => [name, value]));
		function expand(text: string) {
			const result = text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
				const value = variables.get(name);
				if (value === undefined) throw new Error();
				return value;
			});
			if (!safeText(result)) throw new Error();
			return result;
		}
		const q = panel.query;
		let args: Record<string, unknown>;
		if (q.kind === "datadog") {
			args = {
				queries: [expand(q.query)],
				...(q.formula === undefined ? {} : { formulas: [expand(q.formula)] }),
				from: fromIso,
				to: toIso,
				interval: stepMs,
				raw_data: true,
				response_format: "timeseries",
				max_tokens: 20000,
				telemetry: { intent: "Review time series for a dashboard over a completed time window." },
			};
		} else {
			const times = new Map<string, string | number>([
				["${from}", from],
				["${to}", to],
				["${fromSeconds}", from / 1000],
				["${toSeconds}", to / 1000],
				["${fromIso}", fromIso],
				["${toIso}", toIso],
				["${stepMs}", stepMs],
			]);
			// validPanel checked the complete tree. Replace only values, never keys or JSON syntax.
			args = JSON.parse(q.args, (_key, value: unknown) =>
				typeof value === "string" ? (times.get(value) ?? expand(value)) : value,
			);
		}
		if (new TextEncoder().encode(JSON.stringify(args)).length > argumentBytes) throw new Error();
		return args;
	} catch {
		throw new Error("Invalid dashboard request.");
	}
}
