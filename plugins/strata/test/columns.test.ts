import assert from "node:assert/strict";
import { it } from "node:test";
import { epochPlus } from "@earendil-works/pi-roam/v1";
import { checkout, demo, signalIds } from "../checkout.ts";
import { seriesOf } from "../columns.ts";
import { MAX_BYTES, validateDefinition, validateFocus, validateFrames, validatePublication } from "../planner.ts";
import { inspectPage } from "../worker-pages.ts";

function dense() {
	const { definition } = demo();
	const { scope } = definition;
	scope.stepMs = 30_000;
	scope.window.to = epochPlus(scope.window.from, 6 * 3_600_000);
	definition.binding = { source: "synthetic", template: "signals.v1", streams: 64 };
	const ids = signalIds(64);
	definition.panels = Array.from({ length: 16 }, (_, i) => ({
		kind: "plot",
		title: `Metrics ${i}`,
		id: `p${i}`,
		input: "series",
		series: ids.slice(i * 4, i * 4 + 4),
	}));
	definition.links = [];
	return { definition, frames: checkout(definition, false) };
}

it("preflights a six-hour 16-panel board, packs 64×720 real samples and exposes paged source times", () => {
	const { definition, frames } = dense();
	const focus = { panel: "p15", selection: { series: "series-64" } };
	assert.equal(validatePublication({ definition, marks: [{ focus }] }), undefined);
	assert.equal(validateFrames(definition, frames), undefined);
	assert.equal(validateFocus(focus, definition, frames), undefined);
	const { binding: _, ...supplied } = definition;
	assert.equal(validatePublication({ definition: supplied, frames }), undefined);
	const length = Buffer.byteLength(JSON.stringify({ definition: supplied, frames }));
	assert.ok(length < MAX_BYTES);
	assert.equal(frames.series.length, 0);
	const series = seriesOf(frames);
	assert.equal(series.length, 64);
	const { from, to } = definition.scope.window;
	for (const line of series) {
		assert.equal(line.samples.length, 720);
		assert.equal(line.samples[0].at + line.offsetMs, from);
		assert.equal(line.samples[719].at + line.offsetMs + line.stepMs, to);
	}
	const samples: (typeof series)[number]["samples"] = [];
	let cursor = 0;
	for (let part = 0; part < 16; part++) {
		const page = inspectPage(
			{ id: "c", definition, revision: 1, createdAt: to, frames },
			{ threads: [], anchors: [] },
			cursor,
			{ id: "last", author: { kind: "example" }, at: to, focus },
		);
		assert.equal(page.kind, "capture");
		samples.push(...page.rows.flatMap((r) => (r.kind === "series" ? r.series.samples : [])));
		if (page.next === undefined) break;
		assert.ok(page.next > cursor);
		cursor = page.next;
	}
	assert.ok(cursor > 0, "expected more than one response page");
	assert.deepEqual(samples, series[63].samples);
});

it("preserves explicit gaps and refuses mixed representations, misaligned columns and over-budget plans", () => {
	const { definition, frames } = dense();
	const first = frames.blocks![0];
	first.values[4] = null;
	assert.equal(seriesOf(frames)[0].samples[4].value, null);
	assert.ok(validateFrames(definition, { ...frames, series: seriesOf(frames).slice(0, 1) }));
	first.start = epochPlus(first.start, first.stepMs);
	assert.ok(validateFrames(definition, frames));
	definition.scope.stepMs = 10_000;
	assert.match(validateDefinition(definition)!, /65,536/);
	const bad = demo().definition;
	bad.binding!.streams = 2;
	assert.ok(validateDefinition(bad));
});
