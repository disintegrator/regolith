import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { type Patch, RollingQuery } from "../bench/rolling-query.ts";
import { bloodEngine, jsEngine } from "../engine-core.ts";

it("weights every observed sample, distinguishes missing and signed zero, and ranks ties by group", () => {
	const q = new RollingQuery(10, 2, 3);
	q.update(10, [
		{ tick: 7, series: 0, value: 4 },
		{ tick: 7, series: 1, value: 2 },
		{ tick: 9, series: 0, value: 0 },
		{ tick: 8, series: 2, value: 2 },
		{ tick: 7, series: 4, value: -3 },
		{ tick: 8, series: 6, value: -0 },
		{ tick: 8, series: 7, value: 0 },
	]);
	assert.deepEqual(q.summary(0), { count: 3, sum: 6, mean: 2, peak: 4 });
	assert.deepEqual(q.summary(3), { count: 2, sum: 0, mean: 0, peak: -0 });
	assert.deepEqual(q.summary(4), { count: 0, sum: undefined, mean: undefined, peak: undefined });
	assert.deepEqual([...q.top(99)], [0, 1, 3, 2]);
	assert.deepEqual([...q.top(0)], []);
	const copy = q.summary(0);
	copy.sum = 99;
	assert.equal(q.summary(0).sum, 6);
	q.update(10, [
		{ tick: 7, series: 0, value: 99 },
		{ tick: 7, series: 0, value: null },
	]);
	assert.deepEqual(q.summary(0), { count: 2, sum: 2, mean: 1, peak: 2 });
	q.update(11, [{ tick: 10, series: 4, value: -8 }]);
	assert.deepEqual(q.summary(2), { count: 1, sum: -8, mean: -8, peak: -8 });
	assert.deepEqual([...q.top(4)], [1, 0, 3, 2]);
	q.update(12, []);
	assert.deepEqual([...q.top(4)], [0, 2]);
	q.update(11, [{ tick: 8, series: 9, value: 1 }]);
	assert.deepEqual([...q.top(4)], [4]);
	q.update(14, []);
	assert.deepEqual([...q.top(4)], []);
});

it("retains left-fold order, poisons unsafe intermediates even after cancellation and recovers after expiry", () => {
	const q = new RollingQuery(2, 2, 3);
	const max = Number.MAX_SAFE_INTEGER;
	q.update(8, [
		{ tick: 5, series: 0, value: max },
		{ tick: 6, series: 0, value: 1 },
		{ tick: 6, series: 1, value: -1 },
	]);
	assert.deepEqual(q.summary(0), { count: 3, sum: undefined, mean: undefined, peak: max });
	assert.deepEqual([...q.top(1)], []);
	q.update(8, [
		{ tick: 6, series: 0, value: -1 },
		{ tick: 6, series: 1, value: 1 },
	]);
	assert.equal(q.summary(0).sum, max);
	q.update(8, [{ tick: 5, series: 0, value: max + 1 }]);
	assert.equal(q.summary(0).mean, undefined);
	q.update(9, []);
	assert.equal(q.summary(0).sum, 0);
	q.update(10, [
		{ tick: 7, series: 0, value: 1e15 },
		{ tick: 8, series: 0, value: 0.01 },
		{ tick: 8, series: 1, value: -1e15 },
	]);
	assert.equal(q.summary(0).sum, 0);
	q.update(11, []);
	assert.equal(q.summary(0).sum, 0.01 - 1e15);
	q.update(11, [{ tick: 8, series: 1, value: null }]);
	assert.equal(q.summary(0).sum, 0.01);
});

it("matches full chronological rebuilds and stable sorting through sparse edits, wraps, gaps and resets", async () => {
	const stats = { copies: 0, hits: 0, overflows: 0, fallbacks: 0, topKs: 0, aggregates: 0 };
	const wasm = await readFile(new URL("../blood/strata.wasm", import.meta.url));
	const blood = await bloodEngine(Uint8Array.from(wasm).buffer, stats);
	const view = blood.resident!();
	const groups = 13,
		members = 5,
		width = 7,
		series = groups * members;
	const q = new RollingQuery(series, members, width);
	const bytes = q.bufferBytes;
	const rows = new Map<number, number>();
	let seed = 1777;
	function draw(n: number) {
		seed = (1664525 * seed + 1013904223) >>> 0;
		return Math.floor((seed / 4294967296) * n);
	}
	let end = 100;
	for (let i = 0; i < 160; i++) {
		const next = i % 39 === 0 ? end - 2 : i % 27 === 0 ? end + width + 1 : end + draw(3);
		if (next < end) rows.clear();
		end = next;
		for (const key of rows.keys()) if (key < (end - width) * series) rows.delete(key);
		const patches: Patch[] = [];
		for (let j = 0; j < 40; j++) {
			const tick = end - width + draw(width),
				id = draw(series);
			const value =
				[-0, 0, Number.MAX_SAFE_INTEGER, -1e16, 1e-10, 0.1][draw(30)] ?? (j % 11 === 0 ? null : draw(100) - 50);
			patches.push({ tick, series: id, value });
			const key = tick * series + id;
			if (value === null) rows.delete(key);
			else rows.set(key, value);
		}
		q.update(end, patches, i % 2 ? blood : view);
		assert.equal(q.bufferBytes, bytes);
		const means: number[] = [];
		for (let group = 0; group < groups; group++) {
			const ordered = Float64Array.from(
				{ length: width * members },
				(_, k) =>
					rows.get((end - width + Math.floor(k / members)) * series + group * members + (k % members)) ?? NaN,
			);
			const expected = jsEngine.aggregate(ordered, 0, ordered.length);
			assert.deepEqual(q.summary(group), expected);
			means.push(expected.mean ?? NaN);
		}
		const k = 1 + draw(groups + 2);
		const expected = means
			.map((_, id) => id)
			.filter((id) => Number.isFinite(means[id]))
			.sort((a, b) => means[b] - means[a] || a - b)
			.slice(0, k);
		assert.deepEqual([...q.top(k)], expected);
		assert.deepEqual([...q.top(k, blood)], expected);
	}
	assert.ok(stats.aggregates > 0);
	assert.equal(stats.hits, 0);
	view.dispose?.();
	assert.equal(stats.topKs, 160);
	assert.equal(stats.fallbacks, 0);
});

it("caps storage and batches, rejects malformed corrections atomically and releases buffers", () => {
	for (const [series, members, width] of [
		[10001, 1, 1],
		[10000, 1, 101],
		[10, 1, 1001],
		[5, 2, 5],
		[1, 0, 1],
		[1, 1, 0],
		[NaN, 1, 1],
	])
		assert.throws(() => new RollingQuery(series, members, width), RangeError);
	const q = new RollingQuery(2, 1, 4);
	const patch = { tick: 5, series: 0, value: 2 };
	q.update(6, [patch]);
	for (const bad of [
		{ tick: 2 },
		{ tick: 7 },
		{ tick: 4.5 },
		{ series: -1 },
		{ series: 2 },
		{ value: Infinity },
		{ value: NaN },
	])
		assert.throws(
			() =>
				q.update(7, [
					{ ...patch, value: 100 },
					{ ...patch, ...bad },
				]),
			RangeError,
		);
	assert.throws(() => q.update(7, Array(32769).fill(patch)), RangeError);
	assert.throws(() => q.update(Number.MAX_SAFE_INTEGER + 1, []), RangeError);
	assert.throws(() => q.summary(2), RangeError);
	assert.throws(() => q.top(-1), RangeError);
	q.update(6, []);
	assert.equal(q.summary(0).sum, 2);
	q.dispose();
	q.dispose();
	assert.equal(q.bufferBytes, 0);
	assert.throws(() => q.summary(0), /Disposed/);
	assert.throws(() => q.top(1), /Disposed/);
	assert.throws(() => q.update(7, []), /Disposed/);
});
