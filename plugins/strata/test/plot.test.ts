import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { bloodEngine, jsEngine } from "../engine-core.ts";
import type { Block, Series } from "../model.ts";
import { channels, columns, measurement, path, plotCursor, sampleAt, scale, sourceSample } from "../plot.ts";

const window = { from: epochOf(100), to: epochOf(150) };
const stream: Series = {
	id: "a",
	label: "Delta",
	aggregation: "avg",
	unit: "bytes",
	offsetMs: 100,
	stepMs: 10,
	samples: [-4, -2, null, 3, null].map((value, i) => ({ value, at: epochOf(i * 10) })),
};
const line = columns(stream, jsEngine, window, plotCursor().buffers);
it("limits layers to the panel in requested order and inspects original offset samples including null", () => {
	const streams = [stream, { ...stream, id: "b" }, { ...stream, id: "c" }];
	assert.deepEqual(channels(streams, ["c", "a"]), [streams[2], stream]);
	assert.equal(line.latest?.value, null);
	assert.equal(sampleAt(line, 130)?.at, 30);
	assert.equal(sampleAt(line, 120)?.value, null);
	assert.equal(sampleAt(line, 125), undefined);
	assert.equal(columns(stream, jsEngine, { ...window, to: epochOf(140) }, plotCursor().buffers).latest?.value, 3);
	assert.equal(columns({ ...stream, samples: [] }, jsEngine, window, plotCursor().buffers).latest, undefined);
});
it("maps both signs and the threshold, never connecting a gap or separate points", () => {
	const domain = scale([line], -5);
	const { y } = domain;
	assert.deepEqual([y(-5), y(-4), y(3)], [100, 87.5, 0]);
	assert.equal(path(jsEngine, line, 100, window, domain, false), "M0 87.5l0 0L20 62.5M60 0l0 0");
	assert.equal(path(jsEngine, line, 100, window, domain, true), "M0 87.5l0 0M20 62.5l0 0M60 0l0 0");
	assert.equal(scale([]).y(0), 100);
	assert.equal(measurement(-0.001, "per-second"), "-0.001 /s");
	assert.equal(measurement(10, "bytes"), "10 bytes");
	assert.equal(measurement(1.25, "%"), "1.25%");
});
it("publishes only changed crosshair positions, returning to the keyboard timestamp after hover", () => {
	const cursor = plotCursor();
	const seen: (number | undefined)[] = [];
	const release = cursor.subscribe(() => seen.push(cursor.read()));
	cursor.move(120);
	cursor.move(110, true);
	cursor.move(110, true);
	cursor.move(undefined, true);
	cursor.move();
	release();
	cursor.move(100);
	assert.deepEqual(seen, [120, 110, 120, undefined]);
});

// Exercise the renderer above the publication limit without changing that limit.
function denseSeries(): Series {
	return {
		...stream,
		samples: Array.from({ length: 10_000 }, (_, i) => ({
			at: epochOf(i * 10),
			value: i === 5000 ? null : i === 3333 ? -1000 : i === 9999 ? 1000 : i % 17,
		})),
	};
}
const full = { from: epochOf(100), to: epochOf(100_100) };
it("shares columns across panels, zoom and reset; reuses projections but not stale capture data", () => {
	const series = denseSeries();
	const { buffers } = plotCursor();
	let calls = 0;
	const engine = {
		...jsEngine,
		extrema(...args: Parameters<typeof jsEngine.extrema>) {
			calls++;
			return jsEngine.extrema(...args);
		},
	};
	const all = columns(series, engine, full, buffers);
	const lens = { from: epochOf(30_100), to: epochOf(40_100) };
	const subset = columns(series, engine, lens, buffers);
	const reset = columns(series, engine, full, buffers);
	assert.ok(all.times === subset.times && all.values === subset.values && reset.times === all.times);
	assert.deepEqual([subset.start, subset.end, subset.min, subset.max], [3000, 4000, -1000, 16]);
	assert.equal(sampleAt(subset, 33_430)?.value, -1000);
	assert.equal(sampleAt(subset, 40_100), undefined);
	assert.equal(sampleAt(all, 50_100)?.value, null);
	const d = path(engine, all, 10, full, scale([all]), false);
	assert.equal(d.match(/M/g)?.length, 2);
	assert.match(d, /3\.33 100/);
	assert.ok(d.length < 1000);
	path(engine, subset, 10, lens, scale([subset]), false);
	assert.equal(path(engine, reset, 10, full, scale([reset]), false), d);
	assert.equal(calls, 2);
	path(engine, reset, 10, full, scale([reset], 2000), false);
	path(engine, reset, 10, full, scale([reset], 2000), true);
	path(engine, reset, 11, full, scale([reset], 2000), true);
	assert.equal(calls, 5);
	const changed = columns({ ...series, samples: [{ at: epochOf(0), value: 42 }] }, engine, full, buffers);
	assert.ok(changed.values !== all.values);
	assert.equal(changed.first, 42);
});

it("renders the same 10k points after a kernel trap without re-entering the failed instance", async (t) => {
	let entries = 0;
	const trap = () => {
		entries++;
		throw new WebAssembly.RuntimeError("test trap");
	};
	const exports = {
		memory: new WebAssembly.Memory({ initial: 8 }),
		__wasm_call_ctors() {},
		blood_alloc: () => 16,
		blood_free() {},
		extrema: trap,
		bound: trap,
	};
	t.mock.method(WebAssembly, "instantiate", async () => ({ instance: { exports } }));
	const engine = await bloodEngine(new ArrayBuffer(0));
	const series = denseSeries();
	const { buffers } = plotCursor();
	const all = columns(series, jsEngine, full, buffers);
	const domain = scale([all]);
	const actual = path(engine, all, 480, full, domain, true);
	assert.equal(engine.kind, "js");
	const expected = path(jsEngine, all, 480, full, domain, true);
	assert.equal(actual, expected);
	assert.equal(columns(series, engine, full, buffers).end, 10_000);
	assert.equal(entries, 1);
});

it("clips a partial bucket at the left edge without shifting source time or including a touching neighbor", () => {
	const { buffers } = plotCursor();
	const inside = { from: epochOf(117), to: epochOf(119) };
	const slice = columns(stream, jsEngine, inside, buffers);
	assert.deepEqual([slice.start, slice.end, slice.first, slice.latest?.at], [1, 2, -2, 10]);
	assert.equal(sampleAt(slice, 110)?.at, 10);
	assert.equal(path(jsEngine, slice, 100, inside, scale([slice]), false), "M0 100l100 0");
	assert.equal(path(jsEngine, slice, 100, inside, scale([slice]), true), "M0 100l0 0");
	const crossing = { from: epochOf(105), to: epochOf(125) };
	const edge = columns(stream, jsEngine, crossing, buffers);
	assert.equal(path(jsEngine, edge, 100, crossing, scale([edge]), false), "M0 100l25 0M25 50l0 0");
	const gap = { from: epochOf(120), to: epochOf(130) };
	const missing = columns(stream, jsEngine, gap, buffers);
	assert.deepEqual([missing.start, missing.end, missing.latest?.value], [2, 3, null]);
	assert.equal(path(jsEngine, missing, 100, gap, scale([missing]), false), "");
});

it("reuses a board writer for long and short SVG paths without changing numeric rounding or joining gaps", () => {
	const { buffers, writer } = plotCursor();
	const all = columns(denseSeries(), jsEngine, full, buffers);
	const domain = scale([all], 1234.56);
	const pixel = (n: number) => Math.round(n * 100) / 100;
	for (const width of [390, 1025, 10431, 1]) {
		const indices = jsEngine.extrema(all.times, all.values, full.from, full.to, width);
		for (const points of [true, false]) {
			let expected = "";
			let move = true;
			for (const i of indices) {
				if (i === -1) {
					move = true;
					continue;
				}
				const x = pixel(width * ((all.times[i] - full.from) / (full.to - full.from)));
				const point = `${x} ${pixel(domain.y(all.values[i]))}`;
				expected += move || points ? `M${point}l0 0` : `L${point}`;
				move = false;
			}
			assert.equal(path(jsEngine, all, width, full, domain, points, writer), expected);
		}
	}
});

it("reads compact values like expanded buckets and shares only identical aligned grids within the frame", () => {
	const { samples, ...metadata } = stream;
	const previous: Block = { ...metadata, start: epochOf(0), values: samples.map((s) => s.value) };
	const current: Block = { ...previous, id: "b", start: epochOf(100), offsetMs: 0, values: [1, 2, 3, null, 5] };
	const shifted: Block = { ...current, id: "c", start: epochOf(101) };
	const shorter: Block = { ...current, id: "d", values: [1, 2] };
	const blocks = [previous, current, shifted, shorter];
	const { buffers } = plotCursor();
	const [a, b, c, d] = blocks.map((item) => columns(item, jsEngine, window, buffers, blocks));
	assert.ok(a.times === b.times && b.times !== c.times && b.times !== d.times);
	assert.ok(a.values !== b.values);
	assert.deepEqual(sampleAt(a, 120), { at: epochOf(20), value: null });
	assert.deepEqual(sampleAt(b, 120), { at: epochOf(120), value: 3 });
	assert.equal(sampleAt(c, 120), undefined);
	assert.deepEqual(
		samples.map((_, i) => sourceSample(previous, i)),
		samples,
	);
	const fresh = { ...current };
	assert.ok(columns(fresh, jsEngine, window, buffers, [fresh]).times !== b.times);
	for (const view of [window, { from: epochOf(117), to: epochOf(132) }, { from: epochOf(121), to: epochOf(126) }]) {
		const compact = columns(previous, jsEngine, view, buffers, blocks);
		const expanded = columns(stream, jsEngine, view, buffers);
		assert.deepEqual(compact.latest, expanded.latest);
		assert.deepEqual(compact.times, expanded.times);
		assert.deepEqual(compact.values, expanded.values);
		for (const points of [true, false])
			assert.equal(
				path(jsEngine, compact, 127, view, scale([compact]), points),
				path(jsEngine, expanded, 127, view, scale([expanded]), points),
			);
	}
});
