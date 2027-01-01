// Standalone, offline. Synthetic typed columns are materialized once, before timing either engine.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { bloodEngine, type Engine, jsEngine, maxBloodRows } from "../engine-core.ts";

const epoch = Date.UTC(2026, 11, 8);
const times = (length: number, step: number) => Float64Array.from({ length }, (_, i) => epoch + i * step);
const series = Array.from({ length: 100 }, (_, s) => ({
	t: times(10_000, 10),
	v: Float64Array.from({ length: 10_000 }, (_, i) =>
		(i + s) % 373 === 0 ? NaN : 600 + 300 * Math.sin((i + s) / 17) + ((s + 197 * i) % 89),
	),
}));
const starts = times(50_000, 2);
const ends = Float64Array.from(starts, (start, i) => start + ((i * 673) % 4_000));
const logs = times(10_000, 10);
assert.ok(Math.max(series[0].t.length, starts.length, logs.length) <= maxBloodRows);

function plot(engine: Engine) {
	let count = 0;
	for (const { t, v } of series) count += engine.extrema(t, v, epoch, epoch + 100_000, 1_000).length;
	return count;
}
function spans(engine: Engine) {
	return engine.intervals(starts, ends, epoch + 20_000, epoch + 40_000).length;
}
function rows(engine: Engine) {
	const [lo, hi] = engine.range(logs, epoch + 20_000, epoch + 40_000);
	return hi - lo;
}
function cursor(engine: Engine) {
	return engine.nearest(series[0].t, epoch + 27_023);
}
function frame(engine: Engine) {
	return plot(engine) + spans(engine) + rows(engine) + cursor(engine);
}

const start = performance.now();
const bytes = await readFile(new URL("strata.wasm", import.meta.url));
const read = performance.now();
const blood = await bloodEngine(Uint8Array.from(bytes).buffer);
const instantiated = performance.now();
const total = frame(blood);
const first = performance.now();
const jsTotal = frame(jsEngine);
const last = performance.now();
assert.equal(total, jsTotal);
console.log(process.version, process.platform, process.arch, bytes.length, "bytes");
console.log("Cold ms (one observation):", {
	localRead: read - start,
	compileAndInit: instantiated - read,
	bloodFrame: first - instantiated,
	jsFrame: last - first,
});

// Batch tiny queries to reduce timer granularity. Include all copy-in and copy-out costs.
function measure(name: string, fn: (engine: Engine) => number, batch = 1) {
	const sample = (engine: Engine) => {
		let result = 0;
		const t = performance.now();
		for (let i = 0; i < batch; i++) result += fn(engine);
		return { result, ms: (performance.now() - t) / batch };
	};
	const ms = { blood: [] as number[], js: [] as number[] };
	for (let i = 0; i < 36; i++) {
		const [a, b] = i % 2 === 0 ? [blood, jsEngine] : [jsEngine, blood];
		const x = sample(a);
		const y = sample(b);
		assert.equal(x.result, y.result);
		assert.equal(blood.kind, "blood");
		if (i >= 5) {
			ms[a.kind].push(x.ms);
			ms[b.kind].push(y.ms);
		}
	}
	for (const [kind, times] of Object.entries(ms)) {
		times.sort((a, b) => a - b);
		console.log(name, kind, "p50/p95 ms:", times[15].toFixed(6), times[29].toFixed(6));
	}
}
measure("100 x 10k samples at 1000 px", plot);
measure("50k spans", spans, 20);
measure("10k log range", rows, 1000);
measure("10k nearest", cursor, 1000);
