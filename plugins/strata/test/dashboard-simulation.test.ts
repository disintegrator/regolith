import assert from "node:assert/strict";
import { it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { DashboardResult } from "../contract.ts";
import { simulateLayout } from "../dashboard-simulation.ts";
import { dashboardLimits } from "../source/dashboard-recipe.ts";

it("simulates aligned, bounded layers and real gaps for every window without a query or source", () => {
	const units = ["s", "ms", "bytes", "count", "%", "per-second", "scalar"] as const;
	const panels = Array.from({ length: dashboardLimits.panels }, (_, i) => ({
		id: String(i).padStart(93, "a"),
		aggregation: "avg" as const,
		unit: units[i % units.length],
		display: "line" as const,
	}));
	const labels = ["A", "B"] as const;
	for (const minutes of [15, 30, 60] as const) {
		const layout = { minutes, panels };
		const result = simulateLayout(layout, labels);
		assert.deepEqual(result, simulateLayout(layout, labels));
		assert.equal(checkValue(DashboardResult, result), undefined);
		assert.equal(result.window.to - result.window.from, minutes * dashboardLimits.stepMs);
		assert.deepEqual(
			result.panels.map((p) => p.id),
			panels.map((p) => p.id),
		);
		const streams = result.panels.flatMap((p) => p.series);
		assert.equal(new Set(streams.map((s) => s.id)).size, streams.length);
		assert.ok(streams.length <= dashboardLimits.series && streams.length * minutes <= dashboardLimits.samples);
		for (const { series } of result.panels) {
			assert.deepEqual(
				series.map((s) => s.label),
				labels,
			);
			for (const stream of series) {
				assert.equal(stream.samples.length, minutes);
				assert.ok(stream.samples.some((sample) => sample.value === null));
				assert.notEqual(stream.samples.at(-1)?.value, null);
				stream.samples.forEach(({ at, value }, i) => {
					assert.equal(at, result.window.from + i * dashboardLimits.stepMs);
					if (value === null) return;
					if (stream.unit === "%") assert.ok(value >= 0 && value <= 100);
					if (stream.unit === "count" || stream.unit === "bytes") assert.ok(Number.isInteger(value));
				});
			}
		}
	}
});
