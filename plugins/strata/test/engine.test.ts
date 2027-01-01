import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { bloodEngine, fetchEngine, jsEngine, maxBloodRows } from "../engine-core.ts";

const bytes = await readFile(new URL("../blood/strata.wasm", import.meta.url));
const load = () => bloodEngine(Uint8Array.from(bytes).buffer);
const epoch = 1_900_000_000_000;
const times = (...offsets: number[]) => Float64Array.from(offsets, (t) => epoch + t);

it("loads an import-free module and falls back on invalid bytes without a server", async () => {
	const module = await WebAssembly.compile(Uint8Array.from(bytes));
	assert.deepEqual(WebAssembly.Module.imports(module), []);
	const data = "data:application/wasm;base64,";
	assert.equal((await fetchEngine(data + bytes.toString("base64"))).kind, "blood");
	assert.equal(await fetchEngine(data + "AAAA"), jsEngine);
	assert.equal(await fetchEngine(data + bytes.toString("base64"), AbortSignal.abort()), jsEngine);
});

it("keeps the endpoints and extrema of each visible pixel in time order; a run of gaps breaks once", async () => {
	const blood = await load();
	const t = times(-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12);
	const v = Float64Array.of(100, NaN, 2, 9, 3, 1, 2, NaN, NaN, 0, 9, 9, NaN, 100);
	for (const engine of [blood, jsEngine]) {
		assert.deepEqual([...engine.extrema(t, v, epoch, epoch + 12, 1)], [2, 3, 5, 6, -1, 9, 10, 11]);
		assert.deepEqual([...engine.extrema(t, v, epoch, epoch + 12, 3)], [2, 3, 4, 5, 6, -1, 9, 10, 11]);
		assert.deepEqual([...engine.extrema(t, v, epoch + 6, epoch + 8, 10)], []);
		assert.throws(() => engine.extrema(t, v.subarray(1), epoch, epoch + 1, 10), RangeError);
	}
	assert.equal(blood.kind, "blood");
});

it("keeps absolute milliseconds, half-open bounds, duplicate rows and instant spans", async () => {
	const blood = await load();
	const t = times(-1, 0, 0, 1, 2);
	for (const engine of [blood, jsEngine]) {
		assert.equal(engine.nearest(times(), epoch), -1);
		assert.equal(engine.nearest(t, epoch), 1);
		assert.equal(engine.nearest(t, epoch + 1.5), 3);
		assert.deepEqual(engine.range(t, epoch, epoch + 2), [1, 4]);
		assert.deepEqual(engine.range(t, epoch + 2, epoch), [4, 4]);
		assert.deepEqual(
			[...engine.intervals(times(1, -1, 0, -2, 2), times(1, 0, 0, 0.25, 3), epoch, epoch + 2)],
			[0, 2, 3],
		);
		assert.deepEqual([...engine.intervals(t, t, epoch, epoch)], []);
		assert.throws(() => engine.intervals(t, t.subarray(1), epoch, epoch + 1), RangeError);
	}
	assert.equal(blood.kind, "blood");
});

it("matches JS across scratch growth, variable pixel widths, and a per-call fallback beyond capacity", async () => {
	const blood = await load();
	const t = times(1, 2, 3);
	const previous = blood.extrema(t, t, epoch, epoch + 4, 4);
	for (const n of [0, 1, 23, 256, 257, 4_096, 10_000, 50_000, maxBloodRows, maxBloodRows + 1, 3]) {
		const at = Float64Array.from({ length: n }, (_, i) => epoch + Math.floor(i * 0.7));
		const values = Float64Array.from(at, (_, i) => (i % 29 === 0 ? NaN : (i * 197) % 431));
		const ends = Float64Array.from(at, (start, i) => start + (i % 17) * 0.25);
		const from = epoch + Math.floor(n / 8);
		const to = epoch + n;
		for (const width of [1, 13, 1_200]) {
			assert.deepEqual(blood.extrema(at, values, from, to, width), jsEngine.extrema(at, values, from, to, width));
		}
		assert.deepEqual(blood.intervals(at, ends, from, to), jsEngine.intervals(at, ends, from, to));
		assert.equal(blood.nearest(at, from + 0.625), jsEngine.nearest(at, from + 0.625));
		assert.deepEqual(blood.range(at, from, to), jsEngine.range(at, from, to));
		assert.equal(blood.kind, "blood");
	}
	assert.deepEqual([...previous], [0, 1, 2]);
});
