import { epochOf } from "@earendil-works/pi-roam/v1";
import type { Block, Publication } from "../model.ts";
// Mean skips gaps, never zeros. The two eights tie in source order, not alphabetical order.
const fixtures: [string, string, (number | null)[]][] = [
	["flat", "Constant", [9]],
	["burst", "Fast start", [30, 0, 0, 0, 0]],
	["empty", "Floor absent", [null]],
	["late", "Late surge", [0, 1, 1, 1, 19]],
	["tiedZ", "Tied Z", [8]],
	["gaps", "Sparse", [null, null, null, null, 11]],
	["tiedA", "Tied A", [8]],
	["steady", "Even", [7]],
	["zero", "Floor zero", [0]],
	["volatile", "Fluctuations", [-2, -2, -2, 10, -30]],
	["cold", "Floor low", [-9]],
	["hidden", "Floor mild", [-3]],
];
export const ids = fixtures.map(([id]) => id);
export const peak = ["burst", "late", "gaps", "volatile", "flat"];
export const mean = ["gaps", "flat", "tiedZ", "tiedA", "steady"];
export function data(length: number, stepMs: number) {
	const window = { from: epochOf(60_000), to: epochOf(60_000 + length * stepMs) };
	const blocks: Block[] = fixtures.map(([id, label, pattern]) => ({
		id,
		label,
		unit: "count",
		aggregation: "sum",
		stepMs,
		start: window.from,
		offsetMs: 0,
		values: Array.from({ length }, (_, i) => pattern[i % pattern.length]),
	}));
	return { window, blocks };
}
export function rankedCapture(): Publication {
	const { window, blocks } = data(300, 1000);
	return {
		definition: {
			scope: { window, stepMs: 1000, region: "local", service: "fixture" },
			links: [],
			panels: [{ id: "dense", kind: "plot", title: "Activity", input: "series" }],
		},
		marks: [
			{
				note: "Restore the low series",
				focus: {
					panel: "dense",
					selection: { series: "cold", interval: { from: window.from, to: epochOf(window.from + 1000) } },
				},
			},
		],
		frames: {
			version: "fixture",
			coverage: window,
			truncated: false,
			series: [],
			blocks,
			events: [],
			logs: [],
			spans: [],
		},
	};
}
