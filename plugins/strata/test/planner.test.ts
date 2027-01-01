import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf, epochPlus } from "@earendil-works/pi-roam/v1";
import { checkout, checkoutTargets, demo } from "../checkout.ts";
import type { Definition, Focus, Frames, Publication } from "../model.ts";
import {
	MAX_BYTES,
	preview,
	validateDefinition,
	validateFocus,
	validateFrames,
	validatePublication,
} from "../planner.ts";

function supplied() {
	const { definition, marks } = demo();
	const frames = checkout(definition, false);
	delete definition.binding;
	return { definition, frames, marks };
}

it("shares a panel graph and a single input across all three panels, whether supplied or bound", () => {
	const bound = demo();
	const jit = supplied();
	assert.deepEqual(jit.definition.panels, bound.definition.panels);
	assert.deepEqual(jit.definition.links, bound.definition.links);
	assert.equal(validatePublication(bound), undefined);
	assert.equal(validatePublication(jit), undefined);
	assert.deepEqual(preview(bound), { calls: 1, maxBytes: MAX_BYTES, panels: 3 });
	assert.deepEqual(preview(jit), { calls: 0, maxBytes: Buffer.byteLength(JSON.stringify(jit.frames)), panels: 3 });
	assert.ok(validatePublication({ ...bound, frames: jit.frames }));
	assert.ok(validatePublication({ definition: jit.definition }));
});

it("preflights the actual initial IDs and original comparison times, never the late arrival", () => {
	const { definition } = demo();
	const first = checkout(definition, false);
	const next = checkout(definition, true);
	for (const signal of ["series", "logs", "spans"] as const)
		assert.deepEqual(
			first[signal].map((r) => r.id),
			checkoutTargets[signal],
		);
	const [current, previous] = first.series;
	assert.equal(current.samples[0].value, 480);
	assert.equal(current.samples[12].value, 3_100);
	assert.equal(previous.samples[12].at + 3_600_000, current.samples[12].at);
	assert.equal(first.logs[0].traceId, undefined);
	const payment = first.spans[1];
	assert.equal(payment.durationMs, 2_800);
	for (const row of first.logs.slice(1)) {
		assert.equal(row.traceId, payment.traceId);
		assert.ok(row.at >= payment.start && row.at < payment.start + payment.durationMs);
	}
	assert.deepEqual(
		next.logs.filter((r) => r.id !== "late"),
		first.logs,
	);
	const focus = { selection: { rows: ["late"] } };
	assert.ok(validatePublication({ definition, marks: [{ focus }] }));
	assert.ok(validateFocus(focus, definition, first));
	assert.equal(validateFocus(focus, definition, next), undefined);
});

it("refuses unknown fields, executable bindings, cycles, invalid link directions and incompatible units", () => {
	const { definition, frames } = supplied();
	const bound = demo().definition;
	for (const binding of [
		{ ...bound.binding, javascript: "return []" },
		{ ...bound.binding, tool: "other_operation" },
		{ ...bound.binding, template: "checkout.v2" },
		{ ...bound.binding, source: "other" },
	])
		assert.ok(validateDefinition({ ...definition, binding } as Definition));
	const edges: Definition["links"] = [
		{ from: "logs", to: "trend", by: "interval" },
		{ from: "trend", to: "trend", by: "interval" },
		{ from: "trace", to: "missing", by: "trace" },
		{ from: "trend", to: "logs", by: "trace" },
		definition.links[0],
	];
	for (const edge of edges) assert.ok(validateDefinition({ ...definition, links: [...definition.links, edge] }));
	const { panels } = definition;
	assert.ok(validateDefinition({ ...definition, panels: [panels[0], panels[0], panels[2]] }));
	assert.equal(validateDefinition({ ...definition, panels: panels.toReversed() }), undefined);
	Object.assign(frames.series[0], { unit: "seconds" });
	assert.ok(validatePublication({ definition, frames }));
});

it("checks each boundary, preserves gaps, and treats range ends as exclusive", () => {
	const { definition, frames } = supplied();
	const { from, to } = definition.scope.window;
	const wrong: ((copy: Frames) => void)[] = [
		(f) => {
			f.coverage.to = epochPlus(to, 1);
		},
		(f) => {
			f.logs[2].at = to;
		},
		(f) => {
			f.logs[2].id = f.logs[1].id;
		},
		(f) => {
			f.logs.reverse();
		},
		(f) => {
			f.spans[0].parent = "payment";
		},
		(f) => {
			f.spans[1].traceId = "another-trace";
		},
		(f) => {
			f.spans[1].durationMs = 1e300;
		},
		(f) => {
			f.series[1].samples[0].at = epochPlus(from, -3_600_001);
		},
		(f) => {
			f.series[0].samples.splice(2, 1);
		},
		(f) => {
			f.series[0].samples[0].value = 1e300;
		},
	];
	for (const breakFrame of wrong) {
		const copy = structuredClone(frames);
		breakFrame(copy);
		assert.ok(validateFrames(definition, copy), String(breakFrame));
	}
	frames.series[0].samples[2].value = null;
	frames.events[0].at = from;
	frames.logs[2].at = epochPlus(to, -1);
	assert.equal(validateFrames(definition, frames), undefined);
	const focus: Focus = {
		selection: { rows: ["retry-2", "retry-1"], span: "payment", interval: { from: epochPlus(from, 1), to } },
		zoom: { from, to: epochPlus(from, 1) },
		expanded: ["checkout"],
	};
	assert.equal(validateFocus(focus, definition, frames), undefined);
	for (const selection of [
		{},
		{ rows: ["deploy", "deploy"] },
		{ span: "missing" },
		{ series: "missing" },
		{ interval: { from, to: from } },
		{ interval: { from, to: epochPlus(to, 1) } },
	])
		assert.ok(validateFocus({ selection }, definition, frames));
	assert.ok(validateFocus({ ...focus, expanded: ["old"] }, definition, frames));
});

it("rejects unsafe clocks, too many buckets and UTF-8 over budget even for individually short strings", () => {
	const jit = supplied();
	const { scope } = jit.definition;
	assert.ok(validateDefinition({ ...jit.definition, scope: { ...scope, stepMs: 1 } }));
	assert.ok(
		validateDefinition({
			...jit.definition,
			scope: { ...scope, window: { from: epochOf(1e40), to: epochOf(1e42) } },
		}),
	);
	const oversized: Publication = {
		...jit,
		frames: {
			...jit.frames,
			logs: Array.from({ length: 180 }, (_, i) => ({
				...jit.frames.logs[0],
				id: String(i),
				message: "界".repeat(1_000),
			})),
		},
	};
	assert.ok(JSON.stringify(oversized).length < MAX_BYTES);
	assert.match(validatePublication(oversized)!, /512 KiB/);
});

it("permits repeated panels with compatible overlays, refusing undisplayed targets and oversized definitions", () => {
	const { definition, frames } = supplied();
	const plot = definition.panels[0];
	assert.ok(plot.kind === "plot");
	frames.series[1].unit = "bytes";
	// Each panel has one vertical unit; a named subset can use its own scale.
	assert.match(validateFrames(definition, frames)!, /incompatible/);
	const bytes = {
		...plot,
		id: "memory",
		title: "Memory",
		series: ["previous"],
		threshold: { unit: "bytes", value: 500 },
		display: "points",
		width: "half",
	} as const;
	definition.panels = [
		{ ...plot, series: ["current"] },
		{ ...bytes, series: ["previous"] },
	];
	definition.links = [];
	const mark = { focus: { panel: "memory", selection: { series: "previous" } } };
	assert.equal(validatePublication({ definition, frames, marks: [mark] }), undefined);
	assert.ok(validateFocus({ ...mark.focus, panel: "absent" }, definition, frames));
	definition.panels.pop();
	assert.ok(validatePublication({ definition, frames, marks: [mark] }));
	definition.panels = Array.from({ length: 60 }, (_, i) => ({ ...plot, series: ["current"], id: String(i) }));
	assert.equal(validatePublication({ definition, frames }), undefined);
	definition.panels.forEach((p) => {
		p.description = "界".repeat(100);
	});
	assert.match(validateDefinition(definition)!, /12 KiB/);
});

it("signals.v1 derives overlapping sample values from UTC and honors all valid resolutions", () => {
	const { definition } = demo();
	definition.binding = { source: "synthetic", template: "signals.v1" };
	const { scope } = definition;
	for (const duration of [60_000, 3_600_000, 40_960_000, 31 * 86_400_000]) {
		scope.stepMs = Math.max(10_000, Math.ceil(duration / 4096));
		scope.window.to = epochPlus(scope.window.from, duration);
		assert.equal(validateDefinition(definition), undefined);
		const source = checkout(definition, true);
		assert.equal(validateFrames(definition, source), undefined);
		assert.ok(source.series.every((line) => line.samples.length <= 4096 && line.samples.length > 0));
		scope.window = { from: epochPlus(scope.window.from, scope.stepMs), to: epochPlus(scope.window.to, scope.stepMs) };
		const next = checkout(definition, false);
		assert.deepEqual(source.series[0].samples.slice(1), next.series[0].samples.slice(0, -1));
	}
});

it("validates group and dependency order, unit flow, budgets and the IDs of derived marks before a read", () => {
	const { definition } = demo();
	definition.groups = [
		{ id: "main", title: "Incident", layout: "column" },
		{ id: "detail", parent: "main", title: "Details", layout: "row" },
	];
	const trend = definition.panels[0];
	assert.equal(trend.kind, "plot");
	trend.group = "main";
	trend.series = ["current", "previous", "delta"];
	definition.panels[1].group = "detail";
	definition.panels[2].group = "detail";
	definition.panels.push({
		id: "factor",
		group: "main",
		title: "Factor",
		kind: "plot",
		input: "series",
		series: ["relative"],
	});
	const delta = { id: "delta", operation: "difference", left: "current", right: "previous", label: "Delta" } as const;
	const factor = {
		id: "relative",
		operation: "ratio",
		left: "delta",
		right: "previous",
		label: "Relative change",
	} as const;
	definition.transforms = [delta, factor];
	const focus = { panel: "factor", selection: { series: "relative" } };
	const frames = checkout(definition, false);
	const { binding: _, ...snapshot } = definition;
	assert.equal(validatePublication({ definition, marks: [{ focus }] }), undefined);
	assert.equal(validatePublication({ definition: snapshot, frames, marks: [{ focus }] }), undefined);
	assert.equal(validateFocus(focus, definition, frames), undefined);
	for (const patch of [
		{ groups: definition.groups.toReversed() },
		{ groups: definition.groups.slice(0, 1) },
		{ groups: [...definition.groups, definition.groups[0]] },
		{ transforms: [factor, delta] },
		{ transforms: [delta, { ...factor, right: "absent" }] },
		{ transforms: [delta, { ...factor, left: "relative" }] },
		{ transforms: [{ ...delta, left: "relative" }, factor] },
		{ transforms: [delta, factor, { ...delta, id: "current" }] },
		{ transforms: [delta, factor, factor] },
		{ transforms: [delta, factor, { ...delta, id: "badUnit", left: "relative" }] },
		{ panels: [{ ...trend, series: ["relative"] }, ...definition.panels.slice(1)] },
	]) {
		assert.ok(validatePublication({ definition: { ...definition, ...patch } }), JSON.stringify(patch));
		assert.ok(validatePublication({ definition: { ...snapshot, ...patch }, frames }), JSON.stringify(patch));
	}
	definition.binding = { source: "synthetic", template: "signals.v1", streams: 64 };
	definition.scope.window.to = epochPlus(definition.scope.window.from, 1024 * definition.scope.stepMs);
	assert.match(validateDefinition(definition)!, /65,536/);
});
