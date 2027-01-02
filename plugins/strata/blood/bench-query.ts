// Offline from repo root: timeout 60 node plugins/strata/blood/bench-query.ts
// Synthetic panels. CPU only: no React, DOM, painting, source reads or Wasm startup.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { crc32 } from "node:zlib";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { bloodEngine, type Engine, type EngineStats, jsEngine } from "../engine-core.ts";
import type { Interval, Series } from "../model.ts";
import { channels, columns, type Line, path, plotCursor, scale, summaryThreshold } from "../plot.ts";
import { plotColors } from "../plot-colors.ts";
import { seriesView, type SeriesMode } from "../plot-ranking.ts";

const bytes = Uint8Array.from(await readFile(new URL("strata.wasm", import.meta.url))).buffer;
const warm = 8,
	rounds = 24,
	k = 5,
	batch = 1000;
const epoch = Date.UTC(2026, 0, 1),
	stepMs = 60_000;
const counters = (): EngineStats => ({ copies: 0, hits: 0, overflows: 0, fallbacks: 0, aggregates: 0, topKs: 0 });
async function pair(instrument: boolean) {
	const copied = counters(),
		retained = counters();
	const copy = await bloodEngine(bytes, instrument ? copied : undefined);
	const root = await bloodEngine(bytes, instrument ? retained : undefined);
	return { copy, resident: root.resident!(), copied, retained };
}
const audit = await pair(true),
	timed = await pair(false);
const fixture = (count: number, length: number): Series[] =>
	Array.from({ length: count }, (_, s) => ({
		id: `series-${s}`,
		label: `Pool ${s % 4} worker ${s}`,
		unit: "count",
		aggregation: "sum",
		stepMs,
		offsetMs: 0,
		samples: Array.from({ length }, (_, i) => {
			const id = s % 73 === 0 ? s - 1 : s;
			return {
				at: epochOf(epoch + i * stepMs),
				// Periodic duplicate series, negative values, bursts, gaps and entirely absent groups.
				value:
					s % 79 === 0 || (i * 5 + id) % 37 === 0
						? null
						: ((id * 83 + i * 13) % 313) - 100 + ((i + id) % 23 === 0 ? 600 : 0),
			};
		}),
	}));
function slice(length: number, i: number) {
	const start = Math.floor((length * ((i * 17) % 41)) / 160),
		end = length - Math.floor((length * ((i * 23) % 41)) / 160);
	const window: Interval = { from: epochOf(epoch + start * stepMs + 1), to: epochOf(epoch + end * stepMs - 1) };
	return { start, end, window };
}
// Independent reduction for bounded fixture values. No possible unsafe intermediate here.
function reduce(values: Float64Array, start: number, end: number) {
	let count = 0,
		sum = 0,
		peak = -Infinity;
	for (let i = start; i < end; i++) {
		const v = values[i];
		if (!Number.isFinite(v)) continue;
		count++;
		sum += v;
		if (v > peak) peak = v;
	}
	return {
		count,
		peak: count ? peak : undefined,
		sum: count ? sum : undefined,
		mean: count ? sum / count : undefined,
	};
}
function sorted(scores: Float64Array, limit: number) {
	const ids: number[] = [];
	for (let i = 0; i < scores.length; i++) if (Number.isFinite(scores[i])) ids.push(i);
	ids.sort((a, b) => scores[b] - scores[a] || a - b);
	return Int32Array.from(ids.slice(0, limit));
}

function simple(lines: Line[], filter: string, mode: SeriesMode) {
	const needle = filter.trim().toLowerCase();
	const candidates = needle ? lines.filter((l) => l.series.label.toLowerCase().includes(needle)) : lines;
	if (mode === "all") return { visible: candidates, matched: candidates.length, unsafe: 0 };
	const scores = Float64Array.from(
		candidates,
		(l) => (mode === "peak" ? l.max : reduce(l.values, l.start, l.end).mean) ?? NaN,
	);
	return { visible: Array.from(sorted(scores, k), (i) => candidates[i]), matched: candidates.length, unsafe: 0 };
}

type Work = (engine: Engine, reference: boolean) => (round: number) => unknown;
function jobs(group: typeof audit, work: Work) {
	group.resident.reset!();
	return [work(jsEngine, true), work(jsEngine, false), work(group.copy, false), work(group.resident, false)];
}
function quantiles(times: number[]) {
	times.sort((a, b) => a - b);
	return [0.5, 0.95].map((q) => times[Math.ceil(q * times.length) - 1].toFixed(4)).join("/");
}
function measure(name: string, work: Work, expected: { aggregates: number; topKs: number; reuse?: boolean }) {
	const check = jobs(audit, work);
	Object.assign(audit.copied, counters());
	Object.assign(audit.retained, counters());
	let checksum = 0;
	for (let round = 0; round < 2; round++) {
		const results = check.map((run) => run(round));
		for (const result of results.slice(1)) assert.deepEqual(result, results[0], name);
		checksum = crc32(JSON.stringify(results[0]), checksum);
	}
	const { copied, retained } = audit;
	for (const stats of [copied, retained]) {
		assert.equal(stats.fallbacks, 0, name);
		assert.equal(stats.overflows, 0, name);
		assert.ok(stats.copies > 0, name);

		assert.equal(stats.aggregates, 2 * expected.aggregates, name);
		assert.equal(stats.topKs, 2 * expected.topKs, name);
	}
	assert.equal(copied.hits, 0, name);
	if (expected.reuse) assert.ok(retained.hits > 0, name);
	assert.equal(copied.aggregates, retained.aggregates, name);
	assert.equal(copied.topKs, retained.topKs, name);
	const runs = jobs(timed, work);
	const samples = runs.map(() => [] as number[]);
	for (let round = 0; round < warm + rounds; round++) {
		const answers: unknown[] = [];
		const direction = round % 8 < 4 ? 1 : -1;
		for (let j = 0; j < runs.length; j++) {
			const index = (round + j * direction + runs.length) % runs.length;
			const run = runs[index];
			const start = performance.now();
			const answer = run(round);
			const elapsed = performance.now() - start;
			answers[index] = answer;
			if (round >= warm) samples[index].push(elapsed);
		}
		assert.equal(timed.copy.kind, "blood", name);
		assert.equal(timed.resident.kind, "blood", name);
		for (const answer of answers.slice(1)) assert.deepEqual(answer, answers[0], `${name} round ${round}`);
	}
	console.log(
		name,
		...samples.map(quantiles),
		`${retained.aggregates}/${retained.topKs}/${retained.hits}`,
		checksum.toString(16).padStart(8, "0"),
	);
}

// Isolate ranking and per-group reductions from Series packing. topK always copies a mutable score vector.
function kernels(name: string, streams: Series[], length: number) {
	const groups = streams.map((s) => Float64Array.from(s.samples, (x) => x.value ?? NaN));
	const scores = Array.from({ length: 8 }, (_, i) => {
		const { start, end } = slice(length, i);
		return Float64Array.from(groups, (g) => reduce(g, start, end).mean ?? NaN);
	});
	const count = groups.length;
	measure(
		`${name}/top5`,
		(engine, reference) => {
			const top = reference ? sorted : engine.topK!;
			return (i) => top(scores[i % scores.length], k);
		},
		{ aggregates: 0, topKs: 1 },
	);
	for (const stage of ["reduce", "mean5", "pack5"]) {
		const rank = stage !== "reduce",
			pack = stage === "pack5";
		measure(
			`${name}/${stage}`,
			(engine, reference) => {
				const aggregate = reference ? reduce : engine.aggregate!;
				const top = reference ? sorted : engine.topK!;
				return (i) => {
					const { start, end } = slice(length, i);
					const values = rank ? new Float64Array(count) : undefined;
					const results = [];
					for (let s = 0; s < count; s++) {
						if ((pack || count > batch) && s % batch === 0) engine.reset?.();
						let input = groups[s];
						if (pack) {
							const samples = streams[s].samples;
							input = new Float64Array(length);
							for (let j = 0; j < length; j++) input[j] = samples[j].value ?? NaN;
						}
						const result = aggregate(input, start, end);
						if (values) values[s] = result.mean ?? NaN;
						else results.push(result);
					}
					return values ? top(values, k) : results;
				};
			},
			{ aggregates: count, topKs: rank ? 1 : 0, reuse: !pack && count <= batch },
		);
	}
}

// Production window clipping, summary, selection, scale and SVG strings. Changing windows defeat the path cache.
// Retain one immutable snapshot for warm runs. Stress shards clear the one arena rather than inventing unlimited reuse.
function chart(streams: Series[], length: number, mode: SeriesMode, fresh: boolean, filter = ""): Work {
	const count = streams.length;
	const size = count === 263 || count === 400 ? 16 : 1;
	const panels = Array.from({ length: size }, (_, i) =>
		streams.slice(Math.floor((i * count) / size), Math.floor(((i + 1) * count) / size)).map((s) => s.id),
	);
	return (engine, reference) => {
		let cursor = plotCursor();
		return (i) => {
			if (fresh) {
				cursor = plotCursor();
				engine.reset?.();
			}
			const { window } = slice(length, i);
			return panels.map((ids) => {
				const lines = channels(streams, ids).map((stream, s) => {
					if (streams.length > batch && s % batch === 0) engine.reset?.();
					return columns(stream, engine, window, cursor.buffers);
				});
				const {
					visible: selected,
					matched,
					unsafe,
				} = reference ? simple(lines, filter, mode) : seriesView(lines, filter, mode, engine);
				// Palette ordering in Trend depends on *all* source labels even when there are only five winners.
				const colors = plotColors(lines.map((line) => line.series));
				const palette = new Map(lines.map((line, i) => [line, colors[i]]));
				const domain = scale(selected);
				return {
					matched,
					unsafe,
					paths: selected.map((line, s) => {
						if (streams.length > batch && s % batch === 0) engine.reset?.();
						return [
							line.series.id,
							palette.get(line),
							path(engine, line, 560, window, domain, false, cursor.writer),
						];
					}),
				};
			});
		};
	};
}
console.log(process.version, process.platform, process.arch, bytes.byteLength, "Wasm bytes");
console.log(`${warm} warmups + ${rounds} measured; ms p50/p95. Synthetic 560px panels. CPU only, no rendering.`);
console.log(
	"top5=precomputed scores; reduce=all group stats; mean5=reduce + top5. All three prepacked; raw kernels forced.",
);
console.log(
	"263/400: 16 panels; others: one panel. 1k/10k exceed panel limits. Top 5 per panel. Dashboards normally use JS.",
);
console.log("pack5=mean5 including fresh value packing and reset. JS uses insertion; Blood uses heap + copied scores.");
console.log(
	"cold=fresh cursor + pack; warm=retained cursor; both include channels, gated seriesView, palette, scale, SVG strings.",
);
console.log(
	"10k stress: single arena reset every 1000 input/output lines; global top5. No warm Wasm reuse across batches.",
);
console.log("series×buckets/stage simple+sort JS copy resident aggregates/topKs/residentHits(2 audit passes) CRC32");
for (const [count, length] of [
	[100, 60],
	[263, 30],
	[400, 60],
	[64, 720],
	[16, 4096],
	[1000, 60],
	[10000, 60],
]) {
	const name = `${count}x${length}`;
	const streams = fixture(count, length);
	const large = length >= summaryThreshold;
	kernels(name, streams, length);
	for (const fresh of [true, false]) {
		for (const mode of ["all", "peak", "mean"] as const) {
			if (count > batch && (mode === "peak" || (!fresh && mode === "all"))) continue;
			measure(`${name}/${fresh ? "cold" : "warm"}-${mode}`, chart(streams, length, mode, fresh), {
				aggregates: large && mode === "mean" ? count : 0,
				topKs: large && mode !== "all" ? 1 : 0,
				reuse: count <= batch,
			});
		}
	}
	if (count <= batch)
		measure(`${name}/warm-filter`, chart(streams, length, "mean", false, " POOL 1 "), {
			aggregates: large ? count / 4 : 0,
			topKs: large ? 1 : 0,
			reuse: true,
		});
}
