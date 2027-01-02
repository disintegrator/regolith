import assert from "node:assert/strict";
import { it } from "node:test";
import { checkValue, epochOf } from "@earendil-works/pi-roam/v1";
import { DashboardResult } from "../contract.ts";
import type { Series } from "../model.ts";
import { dashboardWindow } from "../source/dashboard-args.ts";
import type { DashboardView } from "../source/dashboard-recipe.ts";
import { dashboardCharts, dashboardViews } from "../source/dashboard-views.ts";
import { recipe } from "./dashboard-worker-fixture.ts";

const inputs = recipe.panels.map((p) => p.id);
function view(operation: DashboardView["operation"], edits: Partial<DashboardView> = {}): DashboardView {
	return {
		id: operation,
		title: `Test ${operation}`,
		display: "line",
		unit: operation === "ratio" ? "scalar" : operation === "percent" ? "%" : "count",
		operation,
		inputs,
		...edits,
	};
}
function line(label: string, ...values: (number | null)[]): Series {
	return {
		id: "line",
		label,
		stepMs: 60000,
		offsetMs: 0,
		aggregation: "sum",
		unit: "count",
		samples: values.map((value, i) => ({ at: epochOf(i * 60000), value })),
	};
}
function reading(left: Series[], right: Series[], minutes: 15 | 30 | 60 = 15): DashboardResult {
	const window = dashboardWindow(minutes, minutes * 60000);
	return {
		createdAt: window.to,
		window,
		panels: inputs.map((id, i) => ({
			id,
			series: (i === 0 ? left : right).map((s, n) => ({ ...s, id: `${id}.${n}` })),
		})),
	};
}
function project(result: DashboardResult, ...views: DashboardView[]) {
	return dashboardViews({ ...recipe, views }, result);
}
const values = (line: Series) => line.samples.slice(0, 5).map((sample) => sample.value);

it("leaves ordinary results alone and reuses reviewed inputs without changing their data", () => {
	const result = reading([line("A", 1)], [line("B", 2)], 30);
	const before = structuredClone(result);
	assert.equal(dashboardViews(recipe, result), result);
	const direct = view("overlay", { inputs: [inputs[1]!], id: "direct", display: "points", group: "Subset" });
	const views = [direct, view("overlay")];
	const charts = dashboardCharts({ ...recipe, views });
	assert.partialDeepStrictEqual(charts[0], {
		id: "direct",
		group: "Subset",
		display: "points",
		source: "right",
		unit: "count",
	});
	assert.equal(charts[1]!.source, "left · right");
	const output = project(result, ...views)!;
	assert.equal(checkValue(DashboardResult, output), undefined);
	assert.deepEqual(
		output.panels.map((p) => p.series.map((s) => s.label)),
		[["B"], ["Panel 1 · A", "Panel 2 · B"]],
	);
	assert.deepEqual(output.window, result.window);
	assert.equal(output.panels[0]!.series[0]!.samples.length, 30);
	assert.deepEqual(result, before);
});

it("aligns sparse unordered samples by exact minute; gaps, zero denominators and overflow stay null", () => {
	const left = line("X", 1, 2, null, 3, Number.MAX_SAFE_INTEGER);
	left.samples.reverse();
	const right = line("X", 4, 0, 2, 5, 2);
	right.samples.splice(3, 1);
	const result = reading([left], [right]);
	const output = project(result, view("sum"), view("difference"), view("ratio"), view("percent"))!;
	assert.deepEqual(
		output.panels.map((p) => values(p.series[0]!)),
		[
			[5, 2, null, null, null],
			[-3, 2, null, null, Number.MAX_SAFE_INTEGER - 2],
			[0.25, null, null, null, Number.MAX_SAFE_INTEGER / 2],
			[25, null, null, null, null],
		],
	);
	assert.equal(checkValue(DashboardResult, output), undefined);
});

it("validates every slot in full grids, even if reordered or containing nulls", () => {
	const cells = Array.from({ length: 60 }, (_, i) => (i === 23 ? null : i));
	const first = line("A", ...cells);
	const second = line("A", ...cells);
	const aligned = () => project(reading([first], [second], 60), view("sum"));
	const expected = cells.map((value, i) => ({ at: i * 60000, value: value === null ? null : value * 2 }));
	assert.deepEqual(aligned()!.panels[0]!.series[0]!.samples, expected);
	first.samples.reverse();
	assert.deepEqual(aligned()!.panels[0]!.series[0]!.samples, expected);
	const last = second.samples.at(-1)!;
	for (const at of [23 * 60000, last.at - 1, 60 * 60000]) {
		second.samples[59] = { at: epochOf(at), value: 1 };
		assert.equal(aligned(), null);
	}
	second.samples[59] = { ...last, value: NaN };
	assert.equal(aligned(), null);
});

it("sums three inputs only where all three supplied the same minute", () => {
	const result = reading([line("A", 0, 1)], [line("A", 2, 2)]);
	const third = { ...recipe.panels[0]!, id: "third" };
	result.panels.push({ id: third.id, series: [line("A", 3, null)] });
	const layout = {
		...recipe,
		panels: [...recipe.panels, third],
		views: [view("sum", { inputs: [...inputs, third.id] })],
	};
	const output = dashboardViews(layout, result)!;
	assert.deepEqual(values(output.panels[0]!.series[0]!), [5, null, null, null, null]);
});

it("pairs equal labels across reversed input order; no broadcast for unmatched or missing groups", () => {
	const result = reading([line("A", 1), line("B", 2), line("C", 4)], [line("B", 8), line("A", 16), line("D", 32)]);
	const projected = project(result, view("sum"))!;
	assert.deepEqual(
		projected.panels[0]!.series.map((s) => [s.label, s.samples[0]!.value]),
		[
			["A", 17],
			["B", 10],
			["C", null],
			["D", null],
		],
	);
	assert.equal(project(result, view("sum", { align: "singleton" })), null);
	result.panels[1]!.series = [];
	assert.ok(
		project(result, view("sum"))!.panels[0]!.series.every((line) => line.samples.every((s) => s.value === null)),
	);
});

it("pairs differently named singleton inputs only under a compatible alignment policy", () => {
	const result = reading([line("A", 2)], [line("B", 4)]);
	assert.equal(project(result, view("percent", { align: "singleton" }))!.panels[0]!.series[0]!.samples[0]!.value, 50);
	assert.deepEqual(
		project(result, view("percent", { align: "label" }))!.panels[0]!.series.map((s) => s.samples[0]!.value),
		[null, null],
	);
});

it("never joins unrelated surviving groups by default, but can pair two ungrouped requests", () => {
	const result = reading([line("A", 2)], [line("B", 4)]);
	const valuesFor = (layout: typeof recipe) =>
		dashboardViews({ ...layout, views: [view("ratio")] }, result)!.panels[0]!.series.map((s) => s.samples[0]!.value);
	assert.deepEqual(valuesFor(recipe), [null, null]);
	const converted = structuredClone(recipe);
	const left = converted.panels[0]!.query;
	assert.ok(left.kind === "json");
	delete left.label;
	const right = { kind: "datadog" as const, query: "sum:synthetic{*} by {site}" };
	converted.panels[1]!.query = right;
	assert.deepEqual(valuesFor(converted), [null, null]);
	right.query = "sum:synthetic{*}";
	assert.deepEqual(valuesFor(converted), [0.5]);
	left.series = "";
	assert.deepEqual(valuesFor(converted), [null, null]);
});

it("keeps Unicode overlay names and IDs distinct across repeated titles and reused views", () => {
	const panels = recipe.panels.map((panel) => ({ ...panel, title: "a".repeat(47) + "🌱" }));
	const long = "🌱".repeat(60);
	const result = reading([line(long, 1)], [line(long, 2)]);
	const layout = { ...recipe, panels, views: [view("overlay"), view("overlay", { id: "copy" })] };
	const output = dashboardViews(layout, result)!;
	assert.deepEqual(output, dashboardViews(layout, result));
	assert.equal(checkValue(DashboardResult, output), undefined);
	const lines = output.panels.flatMap((p) => p.series);
	assert.equal(new Set(lines.map((line) => line.id)).size, 4);
	assert.equal(new Set(lines.map((line) => line.label)).size, 2);
	assert.ok(lines.every((s) => s.label.isWellFormed() && s.label.length <= 120));
});

it("rejects ambiguous labels, mismatched units and off-grid or duplicate samples", () => {
	const a = line("A", 1);
	for (const left of [
		[a, a],
		[{ ...a, unit: "ms" as const }],
		[{ ...a, samples: [...a.samples, ...a.samples] }],
		[{ ...a, samples: [{ at: epochOf(1), value: 1 }] }],
		[{ ...a, offsetMs: 1 }],
		[line("A", Infinity)],
	])
		assert.equal(project(reading(left, [a]), view("sum")), null);
	const result = reading([a], [a]);
	assert.equal(project(result, view("ratio", { unit: "count" })), null);
	assert.equal(project(result, view("sum", { inputs: ["missing", inputs[0]!] })), null);
});

it("counts all padded series and samples on every reused view, rejecting the entire over-budget output", () => {
	const group = Array.from({ length: 50 }, (_, i) => line(`group${i}`, 1));
	const views = Array.from({ length: 6 }, (_, i) => view("overlay", { id: `chart${i}` }));
	assert.ok(project(reading(group, group, 60), ...views.slice(0, 4)));
	assert.equal(project(reading(group, group, 60), ...views.slice(0, 5)), null);
	assert.ok(project(reading(group, group), ...views.slice(0, 5)));
	assert.equal(project(reading(group, group), ...views), null);
	assert.equal(project(reading(group, [...group, line("extra", 1)]), view("overlay")), null);
});
