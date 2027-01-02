// timeout 60 node plugins/strata/blood/bench-rolling.ts
// Synthetic numeric deltas only. The current synthetic feed and MCP return replacements, not patches.
// One tick = one minute. Timings include applying corrections, expiry, reductions and top-eight IDs.
// Both rolling variants update the ring and integer partials in JS. Blood handles mutable score
// ranking and exact rescans of fractional groups, using the copy-per-call (never resident) engine.
// Not timed: generating patches, seeding 60 minutes, parity assertions, Wasm startup, network or rendering.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { type Patch, RollingQuery } from "../bench/rolling-query.ts";
import { summary } from "../bench/summary.ts";
import { type Aggregate, bloodEngine, type Engine, jsEngine } from "../engine-core.ts";

const width = 60,
	members = 10,
	k = 8,
	warmups = 12,
	rounds = 72;
const wasm = await readFile(new URL("strata.wasm", import.meta.url));
const bytes = Uint8Array.from(wasm).buffer;
const exports = WebAssembly.Module.exports(await WebAssembly.compile(bytes));
for (const name of ["reduce", "topk"]) assert.ok(exports.some((fn) => fn.kind === "function" && fn.name === name));
const blood = await bloodEngine(bytes);
const epoch = 30_000_000;

// Independent baseline: flat chronological order per group, no ring, partial sums or dirty flags.
// Shift one slot on each advance, patch late cells in place, then reduce every sample, even if unchanged.
function fullScan(series: number) {
	const groups = series / members;
	const columns = Array.from({ length: groups }, () => new Float64Array(width * members).fill(NaN));
	const scores = new Float64Array(groups);
	const results: Aggregate[] = [];
	let previous = epoch - width;
	return {
		update(end: number, batch: readonly Patch[], engine: Engine) {
			if (end !== previous) {
				// The harness advances one complete slot and supplies all its series.
				for (const column of columns) column.copyWithin(0, members);
				previous = end;
			}
			for (const { series: id, tick, value } of batch) {
				const column = columns[Math.floor(id / members)];
				column[(tick - end + width) * members + (id % members)] = value ?? NaN;
			}
			for (let group = 0; group < groups; group++) {
				const column = columns[group];
				const result = engine.aggregate!(column, 0, column.length);
				scores[group] = result.mean ?? NaN;
				results[group] = result;
			}
			return engine.topK!(scores, k);
		},
		summary: (group: number) => results[group],
	};
}

function run(series: number, advance: boolean, fractional: boolean) {
	const correctionCount = series / 100;
	function value(id: number, tick: number): number | null {
		const n = (tick * 29 + id * 53) % 997;
		return n % 31 === 0 ? null : n % 13 === 0 ? 0 : n - 510 + (fractional ? 0.1 : 0);
	}
	function minute(tick: number): Patch[] {
		return Array.from({ length: series }, (_, id) => ({ series: id, tick, value: value(id, tick) }));
	}
	const jobs = [jsEngine, blood].flatMap((engine) => {
		const baseline = fullScan(series);
		const rolling = new RollingQuery(series, members, width);
		return [
			{
				name: `full-${engine.kind}`,
				times: [] as number[],
				update: (end: number, batch: Patch[]) => baseline.update(end, batch, engine),
				summary: baseline.summary,
			},
			{
				name: `rolling-${engine.kind}`,
				times: [] as number[],
				update(end: number, batch: Patch[]) {
					rolling.update(end, batch, engine);
					return rolling.top(k, engine);
				},
				summary: (id: number) => rolling.summary(id),
				rolling,
			},
		];
	});
	let end = epoch;
	for (let tick = end - width; tick < end; tick++) {
		const seed = minute(tick);
		for (const job of jobs) job.update(tick + 1, seed);
	}
	const calls: number[] = [];
	for (let i = 0; i < warmups + rounds; i++) {
		const batch = advance ? minute(end++) : [];
		for (let j = 0; j < correctionCount; j++) {
			const id = (i * 37 + j * 97) % series;
			const tick = end - 2 - ((i * 31 + j * 17) % (width - 1));
			batch.push({ series: id, tick, value: (i + j) % 7 === 0 ? null : value(id + 13, tick + 3 + i) });
		}
		const results: Int32Array[] = [];
		for (let j = 0; j < jobs.length; j++) {
			const index = (i + j) % jobs.length;
			const job = jobs[index];
			const start = performance.now();
			const ids = job.update(end, batch);
			const elapsed = performance.now() - start;
			if (i >= warmups) job.times.push(elapsed);
			results[index] = ids;
		}
		// Every result, not just the winning group, must equal a fresh chronological scan.
		for (let j = 1; j < jobs.length; j++) assert.deepEqual(results[j], results[0]);
		calls.push(results[0][0]);
		for (let group = 0; group < series / members; group++) {
			const expected = jobs[0].summary(group);
			for (let j = 1; j < jobs.length; j++) assert.deepEqual(jobs[j].summary(group), expected);
		}
	}
	assert.equal(blood.kind, "blood");
	console.log(
		JSON.stringify({
			series,
			groups: series / members,
			width,
			append: advance ? series : 0,
			correctionCount,
			fractional,
			rollingBufferBytes: jobs[1].rolling!.bufferBytes,
			distinctLeaders: new Set(calls).size,
			ms: Object.fromEntries(jobs.map((job) => [job.name, summary(job.times)])),
		}),
	);
	for (const job of jobs) job.rolling?.dispose();
}
for (const series of [1000, 10000])
	for (const fractional of [false, true]) for (const advance of [false, true]) run(series, advance, fractional);
