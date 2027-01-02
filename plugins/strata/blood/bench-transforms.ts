// Offline, synthetic. Run from the repo root with:
// timeout 60 node --import @earendil-works/pi-roam/v1/testing/register plugins/strata/blood/bench-transforms.ts
// Times include alignment, packing, input/output copies, materialization and resident reset per projection.
// No source reads, UI, rendering, input generation, or Wasm instantiation in the timed region.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { summary } from "../bench/summary.ts";
import type { DashboardResult } from "../contract.ts";
import { bloodEngine, type Engine, jsEngine, type Operation } from "../engine-core.ts";
import type { Series, Transform } from "../model.ts";
import { dashboardWindow } from "../source/dashboard-args.ts";
import { type DashboardView, validViews } from "../source/dashboard-recipe.ts";
import { dashboardViews } from "../source/dashboard-views.ts";
import { recipe } from "../test/dashboard-worker-fixture.ts";
import { transformed } from "../transforms.ts";

const bytes = await readFile(new URL("strata.wasm", import.meta.url));
const stats = { copies: 0, hits: 0, overflows: 0, fallbacks: 0 };
const copy = await bloodEngine(Uint8Array.from(bytes).buffer, stats);
const resident = copy.resident!();
let checksum = 0;
function measure(name: string, batch: number, project: (engine?: Engine) => Series[]) {
	const runs = [
		{ key: "production", engine: undefined },
		{ key: "typedJS", engine: jsEngine },
		{ key: "copy", engine: copy },
		{ key: "resident", engine: resident },
	].map((run) => ({ ...run, ms: [] as number[] }));
	const expected = project();
	assert.ok(expected.length);
	const hits = stats.hits;
	for (const { engine } of runs) {
		engine?.reset?.();
		assert.deepEqual(project(engine), expected);
	}
	const reuse = stats.hits - hits;
	for (let round = 0; round < 40; round++) {
		for (const { engine, ms } of runs) {
			const start = performance.now();
			for (let i = 0; i < batch; i++) {
				engine?.reset?.();
				const result = project(engine);
				checksum += result.at(-1)!.samples.at(-1)!.value ?? 0;
			}
			if (round >= 8) ms.push((performance.now() - start) / batch);
		}
		runs.push(runs.shift()!);
	}
	assert.equal(copy.kind, "blood");
	assert.equal(stats.fallbacks, 0);
	console.log(
		name,
		`resident hits/projection: ${reuse}`,
		Object.fromEntries(runs.map(({ key, ms }) => [key, summary(ms)])),
	);
}

const stepMs = 60000;
function line(column: number, group: number, length: number): Series {
	const id = `s${column}.${group}`;
	return {
		id,
		label: `Group ${group}`,
		unit: "count",
		aggregation: "sum",
		offsetMs: 0,
		stepMs,
		samples: Array.from({ length }, (_, i) => {
			const k = column + group + i;
			return { at: epochOf(stepMs * i), value: k % 37 === 0 ? null : k % 17 === 0 ? 0 : (k % 500) + 0.5 };
		}),
	};
}
const unpack = (n: number) => (Number.isNaN(n) ? null : n);

// Fixed grouped fixtures (never a singleton or an overlay). The candidate uses direct views for
// production timestamp validation and padding, so it also pays for that intermediate overlay.
// One contiguous block per source in the first input's label order, reused across all views.
function dashboard(groups: number, minutes: 15 | 30 | 60, sources: number, operations: Operation[], batch: number) {
	const panels = Array.from({ length: sources }, (_, i) => ({ ...recipe.panels[0]!, id: `p${i}` }));
	const ids = panels.map((p) => p.id);
	const views = operations.map((operation, i): DashboardView => ({
		id: `view${i}`,
		title: `Plot ${i}`,
		operation,
		display: "line",
		unit: operation === "ratio" ? "scalar" : operation === "percent" ? "%" : "count",
		inputs: operation === "sum" ? ids : ids.slice(0, 2),
	}));
	const layout = { ...recipe, panels, minutes, views };
	const direct = {
		...layout,
		views: ids.map((id): DashboardView => ({
			id,
			title: id,
			inputs: [id],
			display: "line",
			unit: "count",
			operation: "overlay",
		})),
	};
	const window = dashboardWindow(minutes, minutes * stepMs);
	const data: DashboardResult = {
		createdAt: window.to,
		window,
		panels: ids.map((id, j) => ({
			id,
			series: Array.from({ length: groups }, (_, i) => line(j, j % 2 ? groups - 1 - i : i, minutes)),
		})),
	};
	measure(`dashboard ${sources} × ${groups} × ${minutes}, ${operations.join("+")}`, batch, (engine) => {
		if (!engine) return dashboardViews(layout, data)!.panels.flatMap((p) => p.series);
		if (!validViews(layout)) throw new Error("invalid benchmark layout");
		const aligned = dashboardViews(direct, data)!.panels;
		const labels = aligned[0]!.series.map((s) => s.label);
		const columns = new Map(
			aligned.map(({ id, series }) => {
				const byLabel = new Map(series.map((s) => [s.label, s.samples]));
				const values = new Float64Array(labels.length * minutes);
				let slot = 0;
				for (const label of labels) for (const sample of byLabel.get(label)!) values[slot++] = sample.value ?? NaN;
				return [id, values];
			}),
		);
		const times = aligned[0]!.series[0]!.samples;
		return views.flatMap(({ id, inputs, unit, operation }) => {
			if (operation === "overlay") throw new Error("arithmetic only");
			const values = engine.combine!(
				operation,
				inputs.map((key) => columns.get(key)!),
			);
			return labels.map((label, index): Series => ({
				id: `${id}.${index}`,
				unit,
				label,
				aggregation: operation === "percent" ? "ratio" : operation,
				stepMs,
				offsetMs: 0,
				samples: times.map(({ at }, i) => ({ at, value: unpack(values[index * minutes + i]) })),
			}));
		});
	});
}

// Only the shared-grid case is a candidate. Inspect both clocks before combining, and
// retain the actual output array as the next expression's input. Irregular inputs stay JS.
function capture(size: number, depth: number, batch: number) {
	const a = line(0, 0, size),
		b = line(1, 0, size);
	const sources = [a, b];
	const steps = Array.from({ length: depth }, (_, i): Transform => ({
		id: `o${i}`,
		label: `Result ${i}`,
		operation: i === depth - 1 ? "ratio" : i % 2 ? "sum" : "difference",
		left: i ? `o${i - 1}` : a.id,
		right: b.id,
	}));
	measure(`capture ${size} × ${depth} stages`, batch, (engine) => {
		if (!engine || a.samples.length !== b.samples.length || a.samples.some((s, i) => s.at !== b.samples[i]!.at))
			return transformed(sources, steps);
		const columns = new Map<string, Float64Array>(
			sources.map(({ id, samples }) => {
				const values = new Float64Array(samples.length);
				for (let i = 0; i < values.length; i++) values[i] = samples[i]!.value ?? NaN;
				return [id, values];
			}),
		);
		const result = [...sources];
		for (const { id, label, operation, left, right } of steps) {
			const values = engine.combine!(operation, [columns.get(left)!, columns.get(right)!]);
			columns.set(id, values);
			result.push({
				id,
				label,
				aggregation: operation,
				unit: operation === "ratio" ? "scalar" : a.unit,
				stepMs,
				offsetMs: 0,
				samples: a.samples.map(({ at }, i) => ({ at, value: unpack(values[i]) })),
			});
		}
		return result;
	});
}

console.log(process.version, process.platform, process.arch, "ms per projection, 8 warmups, 32 alternating rounds");
dashboard(2, 15, 2, ["ratio"], 100);
dashboard(25, 60, 16, ["sum"], 6);
dashboard(100, 60, 4, ["sum", "difference", "ratio", "percent"], 3);
capture(30, 2, 100);
capture(4096, 1, 10);
capture(4096, 4, 4);
capture(4096, 14, 2);
console.log({ checksum });
resident.dispose!();
