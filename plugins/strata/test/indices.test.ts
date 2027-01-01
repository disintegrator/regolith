import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { LogTail, logWindow, TraceIndex } from "../indices.ts";
import type { LogRow, Span } from "../model.ts";

function row(n: number, message = `Row ${n}`): LogRow {
	return { id: `row${n}`, at: epochOf(n), service: "api", severity: "info", message };
}

it("keeps chronological order, corrections and a stable bounded pause", () => {
	const feed = new LogTail(3);
	feed.append([row(4), row(2), row(2), row(3)]);
	feed.pause();
	feed.append([row(1), row(5), row(4, "Corrected")]);
	feed.pause();
	assert.deepEqual(feed.rows, [row(2), row(3), row(4)]);
	assert.deepEqual(feed.search("corrected"), []);
	feed.resume();
	assert.deepEqual(feed.rows, [row(3), row(4, "Corrected"), row(5)]);
	assert.deepEqual(feed.search("CORRECTED"), [row(4, "Corrected")]);
	assert.deepEqual(feed.search("row 4"), []);
	assert.deepEqual(logWindow(feed.rows, 2, ["row5"]), { start: 1, rows: [row(4, "Corrected"), row(5)] });
	assert.equal(logWindow(feed.rows, 2, ["row5"], 0).start, 0);
	assert.deepEqual(logWindow(feed.rows, 2, [], 2), { start: 2, rows: [row(5)] });
	assert.throws(() => new LogTail(0), RangeError);
});

function span(id: string, parent?: string): Span {
	return { id, parent, traceId: "trace", name: `step ${id}`, start: epochOf(1), durationMs: 2, status: "ok" };
}

it("jumps by exact ID even across interleaved branches and permits paging away from the selection", () => {
	const trace = new TraceIndex([span("a"), span("b"), span("c", "a"), span("d", "b"), span("e", "c")]);
	assert.deepEqual(trace.ancestors("e"), ["a", "c"]);
	assert.deepEqual(trace.search("STEP E"), ["e"]);
	const near = trace.window([], 2, "e");
	assert.equal(near.start, 2);
	assert.equal(near.total, 4);
	assert.deepEqual(
		near.rows.map((r) => [r.span.id, r.depth, r.open]),
		[
			["c", 1, true],
			["e", 2, false],
		],
	);
	assert.deepEqual(
		trace.window([], 2, "e", 0).rows.map((r) => r.span.id),
		["a", "b"],
	);
	assert.equal(trace.window(["c"], 2).total, 2);
	assert.throws(() => new TraceIndex([span("x", "x")]), RangeError);
	assert.throws(() => new TraceIndex([span("x"), span("x")]), RangeError);
	assert.throws(() => new TraceIndex([span("x"), { ...span("y", "x"), traceId: "other" }]), RangeError);
});
