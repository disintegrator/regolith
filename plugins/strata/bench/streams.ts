import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { LogTail, logWindow, TraceIndex } from "../indices.ts";
import type { LogRow, Span } from "../model.ts";
import { summary } from "./summary.ts";

const epoch = Date.UTC(2026, 0, 1);
const at = (n: number) => epochOf(epoch + n);

const only = process.argv[2];
assert.ok(only === undefined || ["wide", "deep", "steady", "bursty"].includes(only));
function memory() {
	const before = process.memoryUsage();
	let sampledHeap = before.heapUsed;
	return {
		sample() {
			sampledHeap = Math.max(sampledHeap, process.memoryUsage().heapUsed);
		},
		stats() {
			return {
				beforeRSS: before.rss,
				peakRSS: process.resourceUsage().maxRSS * 1024,
				beforeHeap: before.heapUsed,
				sampledHeap,
			};
		},
	};
}

for (const shape of ["wide", "deep"]) {
	if (only && shape !== only) continue;
	const usage = memory();
	const spans: Span[] = Array.from({ length: 50_000 }, (_, i) => ({
		id: `s${i}`,
		parent: i ? `s${shape === "deep" ? i - 1 : 0}` : undefined,
		traceId: "a",
		name: `step ${i}`,
		start: at(i),
		durationMs: 50_000 - i,
		status: "ok",
	}));
	const t = performance.now();
	const trace = new TraceIndex(spans);
	const build = performance.now() - t;
	const search: number[] = [];
	const jump: number[] = [],
		lag: number[] = [];
	for (let i = 0; i < 100; i++) {
		const n = 49_999 - i * 373;
		const start = performance.now();
		const found = trace.search(`step ${n}`);
		const searched = performance.now();
		const window = trace.window([], 50, found[0]);
		const path = trace.ancestors(found[0]);
		const end = performance.now();
		assert.deepEqual(found, [`s${n}`]);
		assert.equal(window.rows.length, 50);
		assert.equal(path.at(-1), spans[n].parent);
		const row = window.rows.find((item) => item.span.id === found[0]);
		assert.equal(row?.span, spans[n]);
		assert.equal(row?.depth, shape === "deep" ? n : 1);
		search.push(searched - start);
		jump.push(end - searched);
		lag.push(end - start);
		usage.sample();
	}
	console.log({
		shape,
		build,
		search: summary(search),
		jump: summary(jump),
		searchToWindow: summary(lag),
		...usage.stats(),
	});
}

for (const shape of ["steady", "bursty"]) {
	if (only && shape !== only) continue;
	const usage = memory();
	const stream = new LogTail();
	const lag: number[] = [],
		visibleLag: number[] = [];
	const batch: number[] = [],
		search: number[] = [];
	const entry = (n: number): LogRow => ({
		id: `r${n}`,
		at: at(n),
		service: "api",
		severity: "info",
		message: `request ${n}`,
	});
	let next = 0;
	let deliveries = 0;
	let pausedRows = 0;
	const interval = 10;
	const origin = performance.now();
	for (let i = 0; i < 100; i++) {
		// Pace the producer against one absolute schedule. Queueing, fixture construction and work all count.
		const due = origin + i * interval;
		while (performance.now() < due) await delay(Math.ceil(due - performance.now()));
		const count = shape === "steady" ? 100 : i % 10 === 9 ? 910 : 10;
		// Reverse the last pair and deliver one already-seen row twice, once with a correction.
		const chunk = Array.from({ length: count }, (_, j) => entry(next + j));
		next += count;
		const last = chunk.pop()!;
		const late = chunk.pop()!;
		chunk.push(last, late, last, { ...late, message: `delayed ${late.id}` });
		deliveries += chunk.length;
		if (i === 40) stream.pause();
		const start = performance.now();
		stream.append(chunk);
		const added = performance.now();
		if (i >= 40 && i < 60) assert.equal(stream.rows.at(-1)?.id, "r3999");
		if (i === 60) stream.resume();
		const q = performance.now();
		const matches = stream.search("delayed");
		const visible = logWindow(stream.rows, 50, [matches.at(-1)!.id]);
		const end = performance.now();
		assert.equal(visible.rows.at(-1)?.id, stream.rows.at(-1)?.id);
		if (i < 40 || i >= 60) assert.equal(matches.at(-1)?.id, late.id);
		lag.push(added - due);
		if (i < 40 || i >= 60) {
			assert.equal(visible.rows.at(-1)?.id, last.id);
			visibleLag.push(end - due);
		} else pausedRows = Math.max(pausedRows, next - 4000);
		usage.sample();
		batch.push(added - start);
		search.push(end - q);
	}
	assert.equal(stream.rows.length, 2000);
	assert.ok(stream.rows.every((row, i) => row.id === `r${8000 + i}`));
	console.log({
		shape,
		deliveries,
		distinct: next,
		retained: stream.rows.length,
		batch: summary(batch),
		searchPage: summary(search),
		interval,
		scheduledToAppend: summary(lag),
		scheduledToVisible: summary(visibleLag),
		pausedRows,
		...usage.stats(),
	});
}
