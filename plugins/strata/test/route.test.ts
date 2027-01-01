import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { checkout, demo } from "../checkout.ts";
import { jsEngine } from "../engine-core.ts";
import { expansion, highlights, indexFrames, period, sceneTarget, typedInterval } from "../inspection.ts";
import { boardRoute, type BoardSpot } from "../route.ts";

it("only the empty path means latest; evidence paths name exact opaque IDs or fail closed", () => {
	for (const value of [
		{ kind: "latest" },
		{ kind: "capture", capture: "c1" },
		{ kind: "capture", capture: "c1", anchor: "a-1" },
		{ kind: "capture", capture: "c1", anchor: "a-1", thread: "t2" },
		{ kind: "capture", capture: "c1", anchor: "a-1", thread: "t2", comment: "r-3" },
		{ kind: "live" },
		{ kind: "window", capture: "c1" },
	] satisfies BoardSpot[])
		assert.deepEqual(boardRoute.parse(boardRoute.format(value)), { value, inner: [] });
	for (const piece of [
		"capture",
		"other/a",
		"capture/..",
		"capture/",
		"capture/a/thread/b",
		"capture/a/anchor/b/extra",
		"capture/a/anchor/b/thread/%",
		"capture/a/anchor/b/thread/t/x",
	]) {
		assert.equal(boardRoute.parse(piece.split("/"))?.value.kind, "invalid", piece);
	}
});

it("parses exact UTC milliseconds without rounding, wrapping the day or normalizing bad dates", () => {
	const from = epochOf(Date.UTC(2026, 1, 28, 23, 59, 59));
	const to = epochOf(from + 2000);
	const window = { from, to };
	assert.deepEqual(typedInterval("23:59:59.999", "2026-03-01 00:00:01", window), { from: from + 999, to });
	assert.equal(period(window), "2026-02-28 23:59:59–2026-03-01 00:00:01 UTC");
	for (const end of ["2026-02-29 00:00", "2026-03-01 00:00:01.001", "24:00", "", "23:59:59", "23:58"])
		assert.equal(typedInterval("23:59:59", end, window), undefined);
});

it("jumps through collapsed parents and separates trace matches from context and disconnected records", () => {
	const { definition } = demo();
	const frames = checkout(definition, false);
	const capture = { definition, frames, createdAt: epochOf(0), id: "a", revision: 1 };
	const selection = { span: "payment" };
	const expanded = expansion({ expanded: [], selection }, frames.spans);
	assert.deepEqual(expanded, ["checkout"]);
	const { trace, logs } = indexFrames(frames);
	assert.equal(trace.window([], 10).total, 1);
	assert.equal(trace.window(expanded, 10).total, 2);
	assert.deepEqual(
		logs.search("retry").map((row) => row.id),
		["retry-1", "retry-2"],
	);
	const linked = highlights(jsEngine, capture, selection);
	assert.deepEqual([...linked.matches], ["retry-1", "retry-2"]);
	assert.deepEqual([...linked.related], ["deploy"]);
	const range = highlights(jsEngine, capture, { interval: linked.intervals[0] });
	assert.deepEqual([...range.spanIds], ["checkout", "payment"]);
	assert.deepEqual([...range.rowIds], ["retry-1", "retry-2"]);
	const separate = highlights(jsEngine, { ...capture, definition: { ...definition, links: [] } }, selection);
	assert.equal(separate.matches.size, 0);
	assert.deepEqual(separate.intervals, []);
});

it("routes a marker and discussion to their original panel, otherwise the first compatible panel", () => {
	const { definition } = demo();
	definition.panels.unshift({
		kind: "plot",
		id: "previous-hour",
		title: "Previous hour",
		series: ["previous"],
		input: "series",
	});
	const selection = { series: "current", interval: definition.scope.window };
	assert.equal(sceneTarget(definition, { selection }), "trend");
	assert.equal(sceneTarget(definition, { selection: { ...selection, series: "previous" } }), "previous-hour");
	const both = { span: "payment", rows: ["retry-2"] };
	assert.equal(sceneTarget(definition, { selection: both }), "trace");
	assert.equal(sceneTarget(definition, { selection: both, panel: "logs" }), "logs");
	assert.equal(
		sceneTarget(
			{ ...definition, panels: definition.panels.slice(-1) },
			{ selection: { interval: selection.interval } },
		),
		"logs",
	);
});

it("duplicate panels do not acquire their neighbour’s links, and extra services are not trace evidence", () => {
	const { definition } = demo();
	const frames = checkout(definition, false);
	const capture = { definition, frames, createdAt: epochOf(0), id: "a", revision: 1 };
	definition.panels.push({ ...definition.panels[0], id: "other-plot" }, { ...definition.panels[2], id: "other-logs" });
	frames.logs.push(
		{ ...frames.logs[2], id: "different-trace", traceId: "trace-2" },
		{ ...frames.logs[0], id: "other-service", service: "different" },
	);
	const interval = { interval: definition.scope.window };
	assert.equal(highlights(jsEngine, capture, interval, "logs", "other-plot").rowIds.size, 0);
	assert.equal(highlights(jsEngine, capture, interval, "other-logs", "trend").rowIds.size, 0);
	const selected = { span: "payment", rows: ["different-trace"] };
	const context = highlights(jsEngine, capture, selected, "logs", "trace");
	assert.deepEqual([...context.matches], ["retry-1", "retry-2"]);
	assert.deepEqual([...context.related], ["deploy"]);
	const mismatched = highlights(jsEngine, capture, { rows: ["different-trace"] }, "logs", "logs");
	assert.equal(mismatched.grouped, false);
	assert.equal(mismatched.matches.size, 0);
	assert.equal(highlights(jsEngine, capture, selected, "other-logs", "trace").grouped, false);
});
