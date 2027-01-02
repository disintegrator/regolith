import { epochOf } from "@earendil-works/pi-roam/v1";
import type { DashboardResult } from "./contract.ts";
import type { Unit } from "./model.ts";
import { dashboardLimits, type DashboardPanel, type DashboardRecipe } from "./source/dashboard-recipe.ts";

// An illustrative clock, never the wall clock or the time of a real observation.
const end = epochOf(Date.UTC(2000, 0, 1, 12));
const { stepMs } = dashboardLimits;

type Layout = {
	minutes: DashboardRecipe["minutes"];
	panels: Pick<DashboardPanel, "id" | "display" | "unit" | "aggregation">[];
};

function magnitude(unit: Unit, fraction: number) {
	switch (unit) {
		case "bytes":
			return Math.round(fraction * 65536);
		case "s":
			return Math.round(fraction * 1000) / 1000;
		case "ms":
			return Math.round(fraction * 1000);
		case "scalar":
			return Math.round(fraction * 100) / 100;
		case "per-second":
			return Math.round(fraction * 100) / 10;
		case "count":
		case "%":
			return Math.round(fraction * 100);
	}
}

/** A shared peak makes interval inspection useful across panels. The generator needs neither filters nor queries. */
export function simulateLayout({ minutes, panels }: Layout, labels: readonly [string, string]): DashboardResult {
	const from = epochOf(end - minutes * stepMs);
	return {
		createdAt: end,
		window: { from, to: end },
		panels: panels.map(({ id, display, aggregation, unit }, index) => ({
			id,
			series: (display === "value" ? [labels[0]] : labels).map((label, layer) => ({
				id: `${id}.${layer}`,
				label,
				aggregation,
				unit,
				stepMs,
				offsetMs: 0,
				samples: Array.from({ length: minutes }, (_, i) => {
					const peak = Math.max(0, 1 - Math.abs(i / minutes - 0.67) * 8);
					const fraction = 0.4 - layer * 0.17 + peak * 0.38 + 0.1 * Math.sin(i * 0.8 + index + layer);
					const gap = i === Math.floor(minutes / 4) + ((index + layer) % 3);
					return { at: epochOf(from + i * stepMs), value: gap ? null : magnitude(unit, fraction) };
				}),
			})),
		})),
	};
}
