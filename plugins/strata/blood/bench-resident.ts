// Offline, from the repository root: timeout 60 node plugins/strata/blood/bench-resident.ts
// Time the actual JS/Wasm bridge (including returned copies), not DOM painting, transport or compilation.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { crc32 } from "node:zlib";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { bloodEngine, type Engine, type EngineStats, jsEngine, maxBloodRows } from "../engine-core.ts";
import type { Interval, Series } from "../model.ts";
import { columns, path, plotCursor, scale, summaryThreshold } from "../plot.ts";

const wasm = Uint8Array.from(await readFile(new URL("strata.wasm", import.meta.url)));
const warmups = 12;
const rounds = 60;
const width = 560;
const epoch = Date.UTC(2026, 0, 1);
const stepMs = 60_000;
const orders = [
	[0, 1, 2],
	[2, 1, 0],
	[1, 2, 0],
	[0, 2, 1],
	[2, 0, 1],
	[1, 0, 2],
];
const counters = (): EngineStats => ({ copies: 0, hits: 0, overflows: 0, fallbacks: 0 });

async function engines(instrument: boolean) {
	const copied = counters();
	const retained = counters();
	const copy = await bloodEngine(wasm.buffer, instrument ? copied : undefined);
	const root = await bloodEngine(wasm.buffer, instrument ? retained : undefined);
	const resident = root.resident!();
	// The original chart pipeline used JS for summaries even with a Blood engine. Only the
	// isolated summary/combine rows use the new kernels via the copy-per-call bridge.
	const legacy: Engine = {
		...copy,
		get kind() {
			return copy.kind;
		},
		summary: jsEngine.summary,
	};
	return { copied, retained, copy, resident, legacy };
}
const audit = await engines(true);
const timed = await engines(false);

type Job = (round: number) => unknown;
type Work = (engine: Engine) => Job;
function prepare(group: Awaited<ReturnType<typeof engines>>, work: Work, legacy: boolean) {
	group.resident.reset!();
	return [jsEngine, legacy ? group.legacy : group.copy, group.resident].map(work);
}
function quantiles(ms: number[]) {
	ms.sort((a, b) => a - b);
	const q = (p: number) => ms[Math.ceil(p * ms.length) - 1].toFixed(4);
	return `${q(0.5)}/${q(0.95)}`;
}
function measure(name: string, work: Work, options: { legacy?: boolean; fresh?: boolean } = {}) {
	const { legacy = false, fresh = false } = options;
	const validate = prepare(audit, work, legacy);
	Object.assign(audit.copied, counters());
	Object.assign(audit.retained, counters());
	// Two complete passes: a cold fill, then an immutable hit (or another deliberately fresh load).
	let checksum = 0;
	for (let i = 0; i < 2; i++) {
		const outputs = validate.map((run) => run(i));
		assert.deepEqual(outputs[1], outputs[0], `${name}: copy`);
		assert.deepEqual(outputs[2], outputs[0], `${name}: resident`);
		checksum = crc32(JSON.stringify(outputs[0]), checksum);
	}
	for (const stats of [audit.copied, audit.retained]) {
		assert.equal(stats.fallbacks, 0, name);
		assert.equal(stats.overflows, 0, name);
		assert.ok(stats.copies > 0, name);
	}
	assert.equal(audit.copied.hits, 0, name);
	if (!fresh) assert.ok(audit.retained.hits > 0, name);
	const jobs = prepare(timed, work, legacy);
	const samples: number[][] = [[], [], []];
	for (let i = 0; i < warmups + rounds; i++) {
		const results: unknown[] = [];
		for (const index of orders[i % orders.length]) {
			const run = jobs[index];
			const start = performance.now();
			const answer = run(i);
			const elapsed = performance.now() - start;
			results[index] = answer;
			if (i >= warmups) samples[index].push(elapsed);
		}
		// Outside timing: compare full outputs, not just index counts or SVG lengths.
		assert.equal(timed.copy.kind, "blood", name);
		assert.equal(timed.resident.kind, "blood", name);
		assert.deepEqual(results[1], results[0], `${name}: copy round ${i}`);
		assert.deepEqual(results[2], results[0], `${name}: resident round ${i}`);
	}
	console.log(name, ...samples.map(quantiles), checksum.toString(16).padStart(8, "0"));
}

function fixture(count: number, length: number): Series[] {
	return Array.from({ length: count }, (_, s) => ({
		id: `stream.${s}`,
		label: `Layer ${s}`,
		unit: "count",
		aggregation: "sum",
		stepMs,
		offsetMs: 0,
		samples: Array.from({ length }, (_, i) => ({
			at: epochOf(epoch + i * stepMs),
			value: (i * 7 + s) % 37 === 0 ? null : ((s * 83 + i * 13) % 313) + ((i + s) % 23 === 0 ? 600 : 0),
		})),
	}));
}
// A different, partly clipped zoom on every redraw defeats the two-entry per-line SVG cache.
function viewport(length: number, round: number): Interval {
	const duration = length * stepMs;
	return {
		from: epochOf(epoch + Math.floor((duration * ((round * 17) % 97)) / 400)),
		to: epochOf(epoch + duration - Math.floor((duration * ((round * 23) % 97)) / 400)),
	};
}
function charts(streams: Series[], stage: "load" | "first" | "zoom"): Work {
	const length = streams[0].samples.length;
	const full = viewport(length, 0);
	const panels = Array.from({ length: 16 }, (_, i) =>
		streams.slice(Math.floor((i * streams.length) / 16), Math.floor(((i + 1) * streams.length) / 16)),
	);
	return (engine) => {
		const reused = plotCursor();
		return (round) => {
			const zoom = stage === "zoom";
			if (!zoom) engine.reset?.();
			const cursor = zoom ? reused : plotCursor();
			const window = zoom ? viewport(length, round) : full;
			return panels.map((panel) => {
				const lines = panel.map((stream) => columns(stream, engine, window, cursor.buffers));
				const domain = scale(lines);
				if (stage === "load") return domain.ticks;
				return lines.map((line) => path(engine, line, width, window, domain, false, cursor.writer));
			});
		};
	};
}

console.log(
	process.version,
	process.platform,
	process.arch,
	wasm.byteLength,
	"Wasm bytes; chart summary threshold",
	summaryThreshold,
);
console.log(`${warmups} warmups + ${rounds} samples, ms p50/p95 per row; 16 panels at ${width}px`);
console.log("load = fresh columns + scale; first = load + SVG; zoom = reused columns + changing viewport + SVG");
console.log(
	"copy = current copy bridge, original JS summary for chart rows. Isolated kernels use their named implementations.",
);
console.log(
	"Inputs: lines x buckets; 50k spans; 10k searches per batch on 10k timestamps. All Wasm results copied out.",
);
console.log("workload JS copy resident CRC32 (first two audit outputs)");
for (const [count, length] of [
	[263, 30],
	[400, 60],
	[16, 4096],
]) {
	const name = `${count}x${length}`;
	const streams = fixture(count, length);
	assert.ok(length <= maxBloodRows);
	for (const stage of ["load", "first", "zoom"] as const)
		measure(`${name}/${stage}`, charts(streams, stage), { legacy: true, fresh: stage !== "zoom" });
	// Isolated numeric kernels start with materialized typed columns, not SVG strings or Series objects.
	const cursor = plotCursor();
	const lines = streams.map((stream) => columns(stream, jsEngine, viewport(length, 0), cursor.buffers));
	measure(`${name}/extrema`, (engine) => (i) => {
		const { from, to } = viewport(length, i);
		return lines.map((line) => engine.extrema(line.times, line.values, from, to, width));
	});
	measure(`${name}/summary`, (engine) => (i) => {
		const { from, to } = viewport(length, i);
		const start = Math.floor((from - epoch) / stepMs);
		const end = Math.ceil((to - epoch) / stepMs);
		return lines.map((line) => engine.summary!(line.values, start, end));
	});
	for (const [arity, op] of [
		[2, "percent"],
		[8, "sum"],
	] as const) {
		const groups = Array.from({ length: Math.floor(count / arity) }, (_, i) =>
			lines.slice(i * arity, i * arity + arity).map((line) => line.values),
		);
		measure(`${name}/${op}${arity}`, (engine) => () => groups.map((group) => engine.combine!(op, group)));
	}
}
const starts = Float64Array.from({ length: 50_000 }, (_, i) => epoch + i * 2);
const ends = Float64Array.from(starts, (start, i) => start + ((i * 673) % 4_000));
assert.ok(starts.length <= maxBloodRows);
measure("50k/intervals", (engine) => (round) => {
	const from = epoch + ((round * 8191) % 80000);
	return engine.intervals(starts, ends, from, from + 20_000);
});
const logs = Float64Array.from({ length: 10_000 }, (_, i) => epoch + 10 * i);
for (const operation of ["range", "nearest"] as const)
	measure(`10k/${operation}`, (engine) => (round) => {
		const results = new Int32Array(logs.length);
		for (let i = 0; i < logs.length; i++) {
			const time = epoch + ((i * 7919 + round * 409) % 100_000);
			if (operation === "nearest") results[i] = engine.nearest(logs, time);
			else {
				const [lo, hi] = engine.range(logs, time, time + 20_000);
				results[i] = lo * 10001 + hi;
			}
		}
		return results;
	});
