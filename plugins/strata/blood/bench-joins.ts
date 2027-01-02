// Synthetic, offline. From the repo root:
// timeout 60 node --import @earendil-works/pi-roam/v1/testing/register plugins/strata/blood/bench-joins.ts
// Compare complete projections, not just lookups. Every invocation starts a fresh dataset
// and emits all source and derived Series. Fixture generation and Wasm startup are excluded.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { epochOf, epochPlus } from "@earendil-works/pi-roam/v1";
import { summary } from "../bench/summary.ts";
import { seriesOf, unpack } from "../columns.ts";
import { bloodEngine, type Engine, type EngineStats, jsEngine } from "../engine-core.ts";
import type { Block, Capture, Series, Transform } from "../model.ts";
import { validateDefinition, validateFrames } from "../planner.ts";
import { transformed } from "../transforms.ts";

type Column = { times: Float64Array; values: Float64Array };
function packedJoin(join: NonNullable<Engine["join"]>) {
	const cache = new Map<string, Column>();
	function packed(line: Series) {
		const prior = cache.get(line.id);
		if (prior) return prior;
		const times = new Float64Array(line.samples.length),
			values = new Float64Array(times.length);
		for (let i = 0; i < times.length; i++) {
			const sample = line.samples[i]!;
			times[i] = sample.at + line.offsetMs;
			values[i] = sample.value ?? NaN;
		}
		const column = { times, values };
		cache.set(line.id, column);
		return column;
	}
	return (left: Series, right: Series, operation: Transform["operation"], id: string) => {
		const a = packed(left),
			b = packed(right);
		const values = join(operation, a.times, a.values, b.times, b.values);
		// Keep both column identities. The next stage can use the resident result without a second upload.
		cache.set(id, { times: a.times, values });
		const samples = left.samples.slice();
		for (let i = 0; i < values.length; i++) {
			const value = values[i]!;
			samples[i] = { at: epochOf(a.times[i]!), value: Number.isNaN(value) ? null : value };
		}
		return samples;
	};
}

function typed(series: Series[], transforms: Transform[], engine: Engine) {
	const join = packedJoin(engine.join!);
	const result = [...series];
	const byId = new Map(series.map((line) => [line.id, line]));
	for (const expression of transforms) {
		const left = byId.get(expression.left);
		const right = byId.get(expression.right);
		if (!left || !right) throw new RangeError("Missing transform operand");
		const { id, label, operation } = expression;
		const derived: Series = {
			id,
			label,
			aggregation: operation,
			unit: operation === "ratio" ? "scalar" : left.unit,
			stepMs: left.stepMs,
			offsetMs: 0,
			samples: join(left, right, operation, id),
		};
		result.push(derived);
		byId.set(id, derived);
	}
	return result;
}

const stepMs = 10000;
const origin = epochOf(Date.UTC(2025, 0, 1));
function block(id: string, n: number, shift: number): Block {
	// Distinct offsets, with the first right bucket two minutes later after alignment.
	const offsetMs = shift ? 3600000 : 60000;
	return {
		id,
		label: id,
		aggregation: "sum",
		unit: "count",
		start: epochPlus(origin, shift - offsetMs),
		stepMs,
		offsetMs,
		values: Array.from({ length: n }, (_, i) => (i % 109 === 0 ? null : i % 31 === 0 ? 0 : ((i * 23) % 457) + 0.5)),
	};
}
function chain(depth: number) {
	return Array.from({ length: depth }, (_, i): Transform => ({
		id: `out${i}`,
		label: `Output ${i}`,
		left: i ? `out${i - 1}` : "a",
		right: "b",
		operation: i === depth - 1 ? "ratio" : i % 2 ? "difference" : "sum",
	}));
}

const stats: EngineStats = { copies: 0, hits: 0, overflows: 0, fallbacks: 0, joins: 0 };
const bytes = await readFile(new URL("strata.wasm", import.meta.url));
const blood = await bloodEngine(Uint8Array.from(bytes).buffer, stats);
const resident = blood.resident!();
let checksum = 0;
function measure(compact: boolean, n: number, depth: number, batch: number) {
	const blocks = [block("a", n, 0), block("b", n - 12, 120000)];
	const rows = blocks.map(unpack);
	// Both forms satisfy the planner's regular-grid invariant. Missing values are explicit nulls.
	const steps = chain(depth);
	const window = { from: origin, to: epochPlus(origin, n * stepMs) };
	const input: Capture = {
		id: "synthetic",
		createdAt: window.to,
		revision: 1,
		definition: {
			scope: { window, service: "demo", region: "test", stepMs },
			panels: [{ id: "metrics", kind: "plot", input: "series", title: "Synthetic", series: [steps.at(-1)!.id] }],
			links: [],
			transforms: steps,
		},
		frames: {
			coverage: window,
			version: "fixture",
			truncated: false,
			...(compact ? { series: [], blocks } : { series: rows }),
			spans: [],
			logs: [],
			events: [],
		},
	};
	assert.equal(validateDefinition(input.definition), undefined);
	assert.equal(validateFrames(input.definition, input.frames), undefined);
	const runs = [
		{ name: "objects", engine: undefined },
		{ name: "typedJS", engine: jsEngine },
		{ name: "copy", engine: blood },
		{ name: "resident", engine: resident },
	].map((run) => ({ ...run, ms: [] as number[] }));
	function project(engine?: Engine) {
		engine?.reset?.();
		const series = seriesOf(input.frames);
		return engine ? typed(series, steps, engine) : transformed(series, steps);
	}
	const expected = project();

	const startHits = stats.hits;
	for (const { engine, name } of runs) {
		const calls = stats.joins!;
		assert.deepEqual(project(engine), expected);
		const expectedJoins = name === "copy" || name === "resident";
		assert.equal(stats.joins! - calls, expectedJoins ? depth : 0);
	}
	const hits = stats.hits - startHits;
	assert.equal(hits, 4 * (depth - 1));
	const total = stats.joins!;
	for (let round = 0; round < 40; round++) {
		for (const { engine, ms } of runs) {
			const start = performance.now();
			for (let i = 0; i < batch; i++) {
				const series = project(engine);
				checksum += series.at(-1)!.samples.at(-5)!.value ?? 0;
			}
			if (round >= 8) ms.push((performance.now() - start) / batch);
		}
		runs.push(runs.shift()!);
	}
	// A JS fallback or a missed Blood call invalidates a timing, even if values match.
	assert.equal(stats.joins! - total, 2 * 40 * batch * depth);
	assert.equal(stats.fallbacks, 0);
	assert.equal(stats.overflows, 0);
	assert.equal(blood.kind, "blood");
	console.log(
		compact ? "compact" : "objects",
		n,
		depth,
		`resident hits/projection: ${hits}`,
		Object.fromEntries(runs.map(({ name, ms }) => [name, summary(ms)])),
	);
}
console.log(process.version, process.arch, "ms per projection, 8 warmups + 32 measured rotating rounds");
for (const compact of [false, true]) {
	measure(compact, 60, 2, 100);
	measure(compact, 512, 3, 30);
	measure(compact, 1024, 4, 10);
	measure(compact, 2048, 4, 6);
	measure(compact, 4096, 1, 10);
	measure(compact, 4096, 4, 4);
	measure(compact, 4096, 8, 3);
	measure(compact, 4096, 14, 2);
}
console.log({ checksum });
resident.dispose!();
