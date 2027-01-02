import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { bloodEngine, jsEngine, maxBloodRows, type EngineStats, type Operation } from "../engine-core.ts";
import { columns, plotCursor, type Line } from "../plot.ts";
import { rankedLines } from "../plot-ranking.ts";

const bytes = Uint8Array.from(await readFile(new URL("../blood/strata.wasm", import.meta.url)));
const epoch = 1_900_000_000_000;
const limit = Number.MAX_SAFE_INTEGER;
const ops = ["sum", "difference", "ratio", "percent"] as const;
const clock = (n: number, step = 1, offset = 0) =>
	Float64Array.from({ length: n }, (_, i) => epoch + offset + step * i);

async function fixture() {
	const stats: EngineStats = { copies: 0, hits: 0, overflows: 0, fallbacks: 0 };
	const parent = await bloodEngine(bytes.buffer, stats);
	const resident = parent.resident!();
	return { stats, parent, resident };
}

// Independent oracles: filter and sort original row positions; look up exact matches in a map rather than walking two clocks.
function leaders(scores: Float64Array, k: number) {
	const rows = Array.from(scores, (score, index) => ({ score, index })).filter((row) => Number.isFinite(row.score));
	rows.sort((a, b) => b.score - a.score || a.index - b.index);
	return Int32Array.from(rows.slice(0, k), (row) => row.index);
}
function reduction(values: Float64Array, start: number, end: number) {
	const finite = values.slice(start, end).filter(Number.isFinite);
	const count = finite.length;
	const peak = count ? finite.reduce((a, b) => (b > a ? b : a)) : undefined;
	const total = finite.reduce((a, b) => (Math.abs(b) > limit || Math.abs(a + b) > limit ? NaN : a + b), 0);
	const sum = count && Number.isFinite(total) ? total : undefined;
	return { count, peak, sum, mean: sum === undefined ? undefined : sum / count };
}
function matched(op: Operation, lt: Float64Array, lv: Float64Array, rt: Float64Array, rv: Float64Array) {
	const right = new Map<number, number>();
	rt.forEach((time, i) => right.set(time, rv[i]));
	return lt.map((time, i) => {
		const a = lv[i],
			b = right.get(time);
		if (b === undefined || Math.abs(a) > limit || Math.abs(b) > limit) return NaN;
		const value = { sum: a + b, difference: a - b, ratio: a / b, percent: (a / b) * 100 }[op];
		return Math.abs(value) <= limit ? value : NaN;
	});
}
function same(actual: Float64Array, expected: Float64Array) {
	assert.equal(actual.length, expected.length);
	const row = actual.findIndex((value, i) => !Object.is(value, expected[i]));
	if (row !== -1)
		assert.fail(`join mismatch at row ${row}: ${actual[row]} vs ${expected[row]} (including signed zero)`);
}

it("reduces only visible finite observations; unsafe sums cannot recover by cancellation or hide a later peak", async () => {
	const { stats, parent, resident } = await fixture();
	const v = Float64Array.of(1e30, NaN, -Infinity, -0, 0, -4, Infinity, limit, 1, -1, Number.MAX_VALUE, 3);
	for (const engine of [jsEngine, parent, resident]) {
		assert.deepEqual(engine.aggregate!(v, 1, 7), { peak: -0, sum: -4, count: 3, mean: -4 / 3 });
		assert.deepEqual(engine.aggregate!(v, 7, 10), { peak: limit, sum: undefined, count: 3, mean: undefined });
		assert.deepEqual(engine.aggregate!(v, 7, 12), {
			peak: Number.MAX_VALUE,
			sum: undefined,
			count: 5,
			mean: undefined,
		});
		for (let start = 0; start <= v.length; start++)
			for (let end = start; end <= v.length; end++) {
				assert.deepEqual(engine.aggregate!(v, start, end), reduction(v, start, end));
			}
		for (const [a, b] of [
			[-1, 1],
			[1, 0],
			[1, NaN],
			[1.5, 3],
			[0, v.length + 1],
		])
			assert.throws(() => engine.aggregate!(v, a, b), RangeError);
	}
	assert.ok(stats.aggregates! > 0);
	assert.equal(stats.fallbacks, 0);
});

it("ranks original positions stably, skipping nonfinite scores and rereading mutable score buffers", async () => {
	const { stats, parent, resident } = await fixture();
	for (const engine of [jsEngine, parent, resident]) {
		const scores = Float64Array.of(NaN, -1, 0, -0, -Infinity, 8, 8, Infinity, 8, 8, 5, -1);
		for (const k of [0, 1, 2, 3, 5, 7, 12, 100]) assert.deepEqual(engine.topK!(scores, k), leaders(scores, k));
		const retained = engine.topK!(scores, 3);
		scores.fill(-5);
		scores[11] = 0;
		assert.deepEqual([...engine.topK!(scores, 3)], [11, 0, 1]);
		assert.deepEqual([...retained], [5, 6, 8]);
		for (const k of [-1, NaN, Infinity, 0.5, limit + 1]) assert.throws(() => engine.topK!(scores, k), RangeError);
	}
	assert.ok(stats.topKs! > 0);
	assert.equal(stats.fallbacks, 0);
});

it("joins exact aligned instants after offsets without filling gaps or borrowing a neighbouring bucket", async () => {
	const { stats, parent, resident } = await fixture();
	const lt = clock(12, 10, -100).map((t) => t + 100);
	const rt = Float64Array.from([-1, 0, 11, 20, 30, 40, 50, 60, 70, 80, 90, 100, 111], (t) => epoch - 51 + t).map(
		(t) => t + 51,
	);
	const lv = Float64Array.of(0, 4, -0, 9, NaN, -2, limit, 1, Infinity, Number.MAX_VALUE, Number.MIN_VALUE, 1);
	const rv = Float64Array.of(3, -2, 7, 2, -0, 9, NaN, 1, -Infinity, 3, Number.MAX_VALUE, -2, 1);
	for (const engine of [jsEngine, parent, resident]) {
		const ratio = engine.join!("ratio", lt, lv, rt, rv);
		same(ratio, Float64Array.of(-0, NaN, -0, NaN, NaN, NaN, limit, NaN, NaN, NaN, -0, NaN));
		for (const op of ops) same(engine.join!(op, lt, lv, rt, rv), matched(op, lt, lv, rt, rv));
		assert.throws(() => engine.join!("ratio", lt, lv.subarray(1), rt, rv), RangeError);
		assert.throws(() => engine.join!("sum", lt, lv, rt.subarray(1), rv), RangeError);
	}
	assert.ok(stats.joins! > 0);
	assert.equal(stats.fallbacks, 0);
});

it("matches independent reductions, stable selections and joins through the 65,536-row kernel ceiling", async () => {
	const { stats, resident } = await fixture();
	assert.equal(maxBloodRows, 65_536);
	const samples = (n: number, seed: number) =>
		Float64Array.from({ length: n }, (_, i) =>
			i % 103 === 0 ? NaN : i % 167 === 0 ? Infinity : (((seed * i) % 109) - 54) / 7,
		);
	for (const n of [0, 1, 2, 5, 31, 255, 256, 257, 4097, 65535, 65536]) {
		resident.reset!();
		const v = samples(n, 13),
			lt = clock(n, 3),
			rt = clock(Math.min(n + 1, maxBloodRows), 2, -1),
			rv = samples(rt.length, 31);
		const start = Math.floor(n / 7);
		const before = { ...stats };
		const sorted = leaders(v, n);
		const expected = reduction(v, start, n);
		for (const engine of [jsEngine, resident]) {
			assert.deepEqual(engine.aggregate!(v, start, n), expected);
			for (const k of [0, 1, 23, n + 1]) assert.deepEqual(engine.topK!(v, k), sorted.subarray(0, k));
		}
		for (const op of ops) {
			const result = matched(op, lt, v, rt, rv);
			same(jsEngine.join(op, lt, v, rt, rv), result);
			same(resident.join!(op, lt, v, rt, rv), result);
		}
		if (n) {
			assert.equal(stats.aggregates, (before.aggregates ?? 0) + 1);
			assert.ok(stats.topKs! >= (before.topKs ?? 0) + 3);
			assert.equal(stats.joins, (before.joins ?? 0) + ops.length);
		}
		assert.equal(stats.fallbacks, 0);
		assert.equal(resident.kind, "blood");
	}
	assert.ok(stats.overflows > 0);
});

it("falls back per oversized input, including a long right-hand clock, then resumes native queries", async () => {
	const { resident, stats } = await fixture();
	const small = clock(5),
		large = clock(65537),
		v = large.map((_, i) => i % 7),
		w = v.slice(0, 5);
	assert.deepEqual(resident.aggregate!(v, 0, 5), reduction(v, 0, 5));
	assert.deepEqual(resident.topK!(v, 3), leaders(v, 3));
	same(resident.join!("sum", small, w, large, v), matched("sum", small, w, large, v));
	same(resident.join!("sum", large, v, small, w), matched("sum", large, v, small, w));
	assert.equal(stats.fallbacks, 4);
	const empty = new Float64Array();
	same(resident.join!("sum", small, w, empty, empty), new Float64Array(5).fill(NaN));
	same(resident.join!("sum", empty, empty, small, w), empty);
	same(resident.join!("sum", small, w, small, w), Float64Array.of(0, 2, 4, 6, 8));
	assert.deepEqual(resident.aggregate!(w, 0, 5), reduction(w, 0, 5));
	assert.deepEqual(resident.topK!(w, 3), leaders(w, 3));
	assert.equal(stats.fallbacks, 4);
	assert.ok(stats.aggregates && stats.topKs && stats.joins);
	assert.equal(resident.kind, "blood");
});

it("keeps retained query results and cached inputs correct across memory growth, overflow, reset and replacement", async (t) => {
	const { instance } = await WebAssembly.instantiate(bytes);
	const memory = instance.exports.memory;
	assert.ok(memory instanceof WebAssembly.Memory);
	t.mock.method(WebAssembly, "instantiate", async () => ({ instance }));
	const { parent, resident, stats } = await fixture();
	const lt = clock(4),
		lv = Float64Array.of(1, 2, 3, 4),
		rt = clock(3, 1, 1),
		rv = Float64Array.of(9, 2, -1);
	const old = resident.join!("sum", lt, lv, rt, rv);
	const top = resident.topK!(old.slice(), 3);
	const { hits, copies } = stats;
	memory.grow(1);
	assert.deepEqual(resident.aggregate!(old, 0, 4), { count: 3, sum: 19, mean: 19 / 3, peak: 11 });
	same(resident.join!("difference", lt, old, rt, rv), Float64Array.of(NaN, 2, 3, 4));
	same(resident.join!("ratio", lt, lv, rt, rv), Float64Array.of(NaN, 2 / 9, 1.5, -4));
	assert.equal(stats.copies, copies);
	assert.equal(stats.hits, hits + 9);
	const long = clock(maxBloodRows),
		left = long.map((_, i) => i % 7),
		right = left.slice();
	const merged = resident.join!("difference", long, left, long, right);
	same(merged, new Float64Array(maxBloodRows));
	assert.ok(stats.overflows > 0);
	const swapped = Float64Array.of(-1, 2, 3);
	same(resident.join!("sum", lt, lv, rt, swapped), Float64Array.of(NaN, 1, 5, 7));
	resident.reset!();
	rv[0] = 42;
	same(resident.join!("sum", lt, lv, rt, rv), Float64Array.of(NaN, 44, 5, 3));
	resident.dispose!();
	rv[0] = 8;
	same(parent.join!("sum", lt, lv, rt, rv), Float64Array.of(NaN, 10, 5, 3));
	rv[0] = 9;
	same(parent.join!("sum", lt, lv, rt, rv), Float64Array.of(NaN, 11, 5, 3));
	same(old, Float64Array.of(NaN, 11, 5, 3));
	assert.deepEqual([...top], [1, 2, 3]);
	assert.equal(stats.fallbacks, 0);
});

function visible(length: number) {
	const { buffers } = plotCursor();
	const window = { from: epochOf(epoch + 15), to: epochOf(epoch + 40) };
	function line(id: string, label: string, inside: (number | null)[]): Line {
		const values = Array<number | null>(length).fill(null);
		values.splice(0, 5, 1e6, ...inside, 1e6);
		return columns(
			{ id, label, offsetMs: 30, stepMs: 10, start: epochOf(epoch - 30), aggregation: "avg", unit: "bytes", values },
			jsEngine,
			window,
			buffers,
		);
	}
	return [
		line("x", "Other", [100, 100, 100]),
		line("empty", "Pool missing", [null, null, null]),
		line("z", "POOL tie", [8, null, null]),
		line("a", "pool tie", [8, 8, 8]),
		line("burst", "pool burst", [18, -10, -8]),
		line("cold", "pool cold", [-99, -2, -2]),
		line("zero", "pool zero", [0, null, 0]),
		line("floor", "pool floor", [-1, -1, -1]),
		line("pool", "Other overflow", [limit, 1, -1]),
	];
}

it("filters labels before ranking visible buckets, retaining source identity and order for ties", async () => {
	const { resident, stats } = await fixture();
	for (const n of [255, 256]) {
		const lines = visible(n),
			original = lines.slice();
		for (const engine of [jsEngine, resident]) {
			assert.equal(rankedLines(lines, "  ", "all", engine), lines);
			assert.deepEqual(rankedLines(lines, "no results", "peak", engine), []);
			const order = (filter: string, mode: "all" | "peak" | "mean") =>
				rankedLines(lines, filter, mode, engine).map((line) => original.indexOf(line));
			assert.deepEqual(order("  PoOl  ", "all"), [1, 2, 3, 4, 5, 6, 7]);
			assert.deepEqual(order("PoOl", "peak"), [4, 2, 3, 6, 7]);
			assert.deepEqual(order(" pool ", "mean"), [2, 3, 4, 6, 7]);
			assert.deepEqual(order("other", "mean"), [0]);
			assert.deepEqual(order("other", "peak"), [8, 0]);
			assert.deepEqual(order("missing", "mean"), []);
			assert.deepEqual(order("missing", "peak"), []);
			assert.deepEqual(order("", "peak"), [8, 0, 4, 2, 3]);
			assert.deepEqual(order("", "mean"), [0, 2, 3, 4, 6]);
			assert.ok(lines.every((line, i) => line === original[i]));
		}
		if (n === 255) assert.equal((stats.aggregates ?? 0) + (stats.topKs ?? 0), 0);
	}
	assert.ok(stats.aggregates && stats.topKs);
	assert.equal(stats.fallbacks, 0);
});

it("rescores visible slices after a zoom, preserving matching source rows and ignoring filtered groups", async () => {
	const { resident, stats } = await fixture();
	const { buffers } = plotCursor();
	const defs = Array.from({ length: 71 }, (_, i) => ({
		id: `group${i}`,
		label: `${i % 3 === 0 ? "North" : "South"} ${70 - i}`,
		offsetMs: 0,
		stepMs: 10,
		start: epochOf(epoch),
		aggregation: "avg" as const,
		unit: "bytes" as const,
		values: Array.from({ length: 257 }, (_, j) => (j % 5 === 0 ? null : j < 128 ? i % 9 : -i)),
	}));
	for (const [a, b] of [
		[0, 128],
		[128, 257],
		[0, 128],
	] as const) {
		const window = { from: epochOf(epoch + 10 * a), to: epochOf(epoch + 10 * b) };
		const lines = defs.map((d) => columns(d, resident, window, buffers));
		const expected = defs
			.filter((d) => d.label.startsWith("North"))
			.map((d) => {
				const values = d.values.slice(a, b).filter((v) => v !== null);
				return { id: d.id, mean: values.reduce((sum, x) => sum + x, 0) / values.length };
			})
			.sort((x, y) => y.mean - x.mean)
			.slice(0, 5)
			.map((d) => d.id);
		const before = { ...stats };
		const result = rankedLines(lines, " nOrTh ", "mean", resident);
		assert.deepEqual(
			result.map((line) => line.series.id),
			expected,
		);
		assert.equal(stats.aggregates, (before.aggregates ?? 0) + 24);
		assert.equal(stats.topKs, (before.topKs ?? 0) + 1);
		assert.equal(stats.copies, before.copies + 1, "only the newly computed scores need copying");
	}
	assert.equal(stats.fallbacks, 0);
});

it("uses JS for absent query exports without disabling resident range lookups", async (t) => {
	const { instance } = await WebAssembly.instantiate(bytes);
	const exports = { ...instance.exports, reduce: undefined, topk: undefined, join: undefined };
	t.mock.method(WebAssembly, "instantiate", async () => ({ instance: { exports } }));
	const { resident, stats } = await fixture();
	const times = clock(3),
		values = Float64Array.of(-1, NaN, 2);
	assert.deepEqual(resident.aggregate!(values, 0, 3), reduction(values, 0, 3));
	assert.deepEqual(resident.topK!(values, 2), Int32Array.of(2, 0));
	same(resident.join!("sum", times, values, times, values), Float64Array.of(-2, NaN, 4));
	assert.deepEqual(resident.range(times, epoch + 1, epoch + 3), [1, 3]);
	assert.equal(stats.fallbacks, 3);
	assert.equal(resident.kind, "blood");
});
