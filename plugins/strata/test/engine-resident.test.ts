import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { bloodEngine, fetchEngine, jsEngine, maxBloodRows } from "../engine-core.ts";

const bytes = Uint8Array.from(await readFile(new URL("../blood/strata.wasm", import.meta.url)));
const load = () => bloodEngine(bytes.buffer);
const epoch = 1_900_000_000_000;

it("the ordinary engine reads mutations, including overlapping views of one buffer", async () => {
	const engine = await load();
	const backing = Float64Array.of(-1, epoch, epoch + 2, epoch + 4, epoch + 6, epoch + 8, epoch + 10, epoch + 12);
	const times = backing.subarray(1, 6);
	const values = Float64Array.of(1, 2, 3, 4, 5);
	const query = () => engine.extrema(times, values, epoch, epoch + 11, 1);
	const original = query();
	assert.deepEqual([...original], [0, 4]);
	assert.equal(engine.nearest(times, epoch + 4), 2);
	values.set([1, -7, NaN, 6, 1]);
	times.set([epoch, epoch + 1, epoch + 2, epoch + 4, epoch + 10]);
	assert.deepEqual([...query()], [0, 1, -1, 3, 4]);
	assert.equal(engine.nearest(times, epoch + 4), 3);
	assert.deepEqual(engine.range(backing.subarray(2, 7), epoch + 2, epoch + 10), [1, 3]);
	assert.deepEqual([...original], [0, 4]);
	assert.equal(engine.kind, "blood");
});

it("an invalid module or missing kernel ABI selects the JS fallback without affecting a healthy engine", async () => {
	const healthy = await load();
	// The second input is a valid but empty Wasm module, not a Strata kernel library.
	for (const payload of [bytes.slice(0, 18), Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)]) {
		const fallback = await fetchEngine(`data:application/wasm;base64,${Buffer.from(payload).toString("base64")}`);
		assert.equal(fallback, jsEngine);
		assert.equal(fallback.nearest(Float64Array.of(2, 4), 3), 0);
	}
	assert.equal(healthy.kind, "blood");
});

async function fixture() {
	const stats = { copies: 0, hits: 0, overflows: 0, fallbacks: 0 };
	const parent = await bloodEngine(bytes.buffer, stats);
	const resident = parent.resident!();
	assert.equal(resident.kind, "blood");
	return { parent, resident, stats };
}

// Compare every IEEE value, ignoring only the payload/sign of a NaN. The sign of zero matters.
function same(actual: Float64Array, expected: Float64Array) {
	assert.equal(actual.length, expected.length);
	const bad = actual.findIndex((value, i) => !Object.is(value, expected[i]));
	if (bad !== -1) assert.fail(`row ${bad}: expected ${expected[bad]}, got ${actual[bad]} (signed zero checked)`);
}

it("scans only the requested slice, omitting all nonfinite samples", async () => {
	const { parent, resident, stats } = await fixture();
	const v = Float64Array.of(99, NaN, -Infinity, -0, Infinity, 42, -7, NaN, -111);
	const absent = { first: undefined, min: undefined, max: undefined };
	for (const engine of [jsEngine, parent, resident]) {
		assert.deepEqual(engine.summary!(v, 1, 8), { first: -0, min: -7, max: 42 });
		assert.deepEqual(engine.summary!(v, 4, 7), { first: 42, min: -7, max: 42 });
		assert.deepEqual(engine.summary!(v, 1, 3), absent);
		const limits = Float64Array.of(NaN, Number.MAX_VALUE, -Number.MAX_VALUE, Infinity);
		assert.deepEqual(engine.summary!(limits, 0, 4), {
			first: Number.MAX_VALUE,
			min: -Number.MAX_VALUE,
			max: Number.MAX_VALUE,
		});
		assert.deepEqual(engine.summary!(Float64Array.of(-0, 0), 0, 2), { first: -0, min: -0, max: -0 });
		assert.deepEqual(engine.summary!(v, v.length, v.length), absent);
		assert.deepEqual(engine.summary!(new Float64Array(), 0, 0), absent);
		for (const [start, end] of [
			[-1, 1],
			[2, 1],
			[0, 10],
			[0.5, 1],
			[0, NaN],
			[0, Infinity],
		] as const)
			assert.throws(() => engine.summary!(v, start, end), RangeError);
	}
	assert.equal(stats.fallbacks, 0);
	assert.equal(resident.kind, "blood");
});

it("preserves half-open duplicate ranges, ties, gaps and unsorted instant spans on repeated resident reads", async () => {
	const { resident, stats } = await fixture();
	const t = Float64Array.from([-5, 0, 0, 1, 2, 4, 5, 6, 7, 8, 10], (offset) => epoch + offset);
	const v = Float64Array.of(0, NaN, 7, 10, -4, 8, NaN, Infinity, -Infinity, -0, 11);
	const starts = Float64Array.of(epoch + 9, epoch - 10, epoch, epoch + 1, epoch - 2);
	const ends = Float64Array.of(epoch + 9, epoch + 1, epoch, epoch + 2, epoch);
	assert.equal(resident.nearest(t, epoch), 1);
	assert.equal(resident.nearest(t, epoch + 3), 4);
	assert.deepEqual(resident.range(t, epoch, epoch + 2), [1, 4]);
	assert.deepEqual([...resident.extrema(t, v, epoch, epoch + 10, 1)], [2, 3, 4, 5, -1, 9]);
	assert.deepEqual([...resident.intervals(starts, ends, epoch, epoch + 9)], [1, 2, 3]);
	const retained = resident.extrema(t, v, epoch, epoch + 10, 1);
	const copies = stats.copies;
	for (const [from, to] of [
		[epoch - 1, epoch + 1],
		[epoch, epoch],
		[epoch + 20, epoch - 20],
		[epoch - 20, epoch + 20],
	] as const) {
		assert.deepEqual(resident.range(t, from, to), jsEngine.range(t, from, to));
		assert.deepEqual(resident.intervals(starts, ends, from, to), jsEngine.intervals(starts, ends, from, to));
		for (const width of [1, 2, 1280])
			assert.deepEqual(resident.extrema(t, v, from, to, width), jsEngine.extrema(t, v, from, to, width));
	}
	assert.deepEqual([...retained], [2, 3, 4, 5, -1, 9]);
	assert.equal(stats.copies, copies);
	assert.ok(stats.hits > 0);
	assert.equal(stats.fallbacks, 0);
});

it("combines signed zeros and gaps, refusing unsafe inputs and intermediate sums", async () => {
	const { parent, resident, stats } = await fixture();
	const max = Number.MAX_SAFE_INTEGER;
	const a = Float64Array.of(1, 0, -0, 9, NaN, Infinity, 4, max, Number.MAX_VALUE, Number.MIN_VALUE);
	const b = Float64Array.of(2, -3, 2, -0, 1, 2, -Infinity, 1, Number.MAX_VALUE, -2);
	const c = Float64Array.of(4, 1, 2, 3, 4, 5, 6, -1, 0, 1);
	for (const engine of [jsEngine, parent, resident]) {
		const ratio = engine.combine!("ratio", [a, b]);
		same(ratio, Float64Array.of(0.5, -0, -0, NaN, NaN, NaN, NaN, max, NaN, -0));
		same(engine.combine!("percent", [a, b]), Float64Array.of(50, -0, -0, NaN, NaN, NaN, NaN, NaN, NaN, -0));
		same(engine.combine!("sum", [a, b, c]), Float64Array.of(7, -2, 4, 12, NaN, NaN, NaN, NaN, NaN, -1));
		same(engine.combine!("difference", [a, b]), Float64Array.of(-1, 3, -2, 9, NaN, NaN, NaN, max - 1, NaN, 2));
		assert.throws(() => engine.combine!("sum", [a]), RangeError);
		assert.throws(() => engine.combine!("difference", [a, b, c]), RangeError);
		assert.throws(() => engine.combine!("ratio", [a, b.subarray(1)]), RangeError);
		assert.throws(() => engine.combine!("percent", []), RangeError);
		assert.equal(engine.combine!("sum", [a.subarray(0, 0), b.subarray(0, 0)]).length, 0);
		assert.equal(ratio[0], 0.5);
	}
	assert.equal(stats.fallbacks, 0);
});

it("chains resident outputs as inputs without copying again and preserves the returned arrays", async () => {
	const { parent, resident, stats } = await fixture();
	const a = Float64Array.of(4, 5, NaN, 0);
	const b = Float64Array.of(2, -5, 6, 0);
	const summed = resident.combine!("sum", [a, b]);
	const { copies, hits } = stats;
	assert.equal(copies, 2);
	const ratio = resident.combine!("ratio", [a, summed]);
	assert.equal(stats.copies, copies);
	assert.ok(stats.hits >= hits + 2);
	same(summed, Float64Array.of(6, 0, NaN, 0));
	same(ratio, Float64Array.of(4 / 6, NaN, NaN, NaN));
	const many = Array.from({ length: 17 }, (_, i) => (i % 2 ? b : a));
	assert.throws(() => resident.combine!("sum", many), RangeError);
	assert.throws(() => jsEngine.combine("sum", many), RangeError);
	same(resident.combine!("sum", many.slice(0, 16)), Float64Array.of(48, 0, NaN, 0));
	same(resident.combine!("sum", many.slice(0, 15)), Float64Array.of(46, 5, NaN, 0));
	parent.combine!("difference", [a, b]);
	resident.reset!();
	resident.combine!("sum", [b, b]);
	resident.dispose!();
	same(summed, Float64Array.of(6, 0, NaN, 0));
	same(ratio, Float64Array.of(4 / 6, NaN, NaN, NaN));
	assert.equal(stats.fallbacks, 0);
});

it("matches JS through the row ceiling and spills only oversized calls to JS", async () => {
	const { resident, stats } = await fixture();
	assert.equal(maxBloodRows, 65_536);
	for (const n of [0, 1, 255, 256, 257, 4097, maxBloodRows - 1, maxBloodRows, maxBloodRows + 1, 9]) {
		resident.reset!();
		const t = Float64Array.from({ length: n }, (_, i) => epoch + Math.floor(i * 0.75));
		const v = Float64Array.from(t, (_, i) =>
			i % 129 === 0 ? NaN : i % 151 === 0 ? Infinity : ((i * 117) % 947) - 473,
		);
		const ends = Float64Array.from(t, (x, i) => x + (i % 31));
		const from = epoch + Math.floor(n / 6),
			to = epoch + n;
		const fallbacks = stats.fallbacks;
		assert.equal(resident.nearest(t, from + 0.5), jsEngine.nearest(t, from + 0.5));
		assert.deepEqual(resident.range(t, from, to), jsEngine.range(t, from, to));
		for (const width of [1, 13, 1600])
			assert.deepEqual(resident.extrema(t, v, from, to, width), jsEngine.extrema(t, v, from, to, width));
		assert.deepEqual(resident.intervals(t, ends, from, to), jsEngine.intervals(t, ends, from, to));
		assert.deepEqual(resident.summary!(v, Math.floor(n / 3), n), jsEngine.summary!(v, Math.floor(n / 3), n));
		for (const op of ["sum", "difference", "ratio", "percent"] as const) {
			const inputs = op === "sum" ? [t, v, ends, v] : [v, t];
			same(resident.combine!(op, inputs), jsEngine.combine!(op, inputs));
		}
		if (n > maxBloodRows) assert.ok(stats.fallbacks > fallbacks);
		else assert.equal(stats.fallbacks, fallbacks);
		assert.equal(resident.kind, "blood");
	}
});

it("keeps full arena inputs hot while scratch handles overflow and ordinary mutable arrays", async () => {
	const { parent, resident, stats } = await fixture();
	const t = Float64Array.from({ length: maxBloodRows }, (_, i) => epoch + i);
	const v = Float64Array.from(t, (_, i) => (i % 2 === 0 ? i : NaN));
	const retained = resident.extrema(t, v, epoch, epoch + t.length, 1);
	assert.equal(stats.copies, 2);
	assert.equal(stats.overflows, 0);
	assert.equal(retained.length, maxBloodRows - 1);
	const edge = Float64Array.of(0, 1, 2);
	assert.equal(resident.nearest(edge, 2), 2);
	assert.ok(stats.overflows > 0);
	const slow = resident.combine!("difference", [v, t]);
	const mutable = t.slice();
	assert.equal(parent.nearest(mutable, epoch), 0);
	mutable[0] = epoch - 9;
	assert.equal(parent.nearest(mutable, epoch), 1);
	const { copies, hits } = stats;
	assert.deepEqual(resident.range(t, epoch + 7, epoch + 9), [7, 9]);
	assert.deepEqual(resident.summary!(v, 0, 5), { first: 0, min: 0, max: 4 });
	assert.equal(stats.copies, copies);
	assert.ok(stats.hits >= hits + 2);
	same(slow, jsEngine.combine!("difference", [v, t]));
	assert.deepEqual(retained, jsEngine.extrema(t, v, epoch, epoch + t.length, 1));
	resident.reset!();
	const spills = stats.overflows;
	resident.nearest(edge, 1);
	assert.equal(stats.overflows, spills);
	assert.equal(stats.fallbacks, 0);
});

it("replaces snapshots by identity, resets reused arrays, and isolates disposal from other residents", async () => {
	const { parent, resident, stats } = await fixture();
	const peer = parent.resident!();
	const other = await fixture();
	const a = Float64Array.of(0, 2, 5);
	const replacement = Float64Array.of(0, 4, 5);
	assert.equal(resident.nearest(a, 3), 1);
	assert.equal(resident.nearest(replacement, 2), 0);
	assert.equal(resident.nearest(a, 2), 1);
	assert.deepEqual([stats.copies, stats.hits], [2, 1]);
	assert.equal(other.resident.nearest(a, 2), 1);
	assert.deepEqual([other.stats.copies, other.stats.hits], [1, 0]);
	assert.equal(peer.nearest(a, 2), 1);
	assert.equal(stats.copies, 3);
	assert.equal(resident.nearest(a, 2), 1);
	assert.equal(stats.copies, 4);
	// The immutable dataset is released before editing and re-uploading the same identity.
	resident.reset!();
	other.resident.reset!();
	a[1] = 5;
	assert.equal(resident.nearest(a, 2), 0);
	assert.equal(stats.copies, 5);
	resident.dispose!();
	resident.dispose!();
	assert.equal(resident.kind, "js");
	assert.equal(resident.nearest(a, 2), 0);
	assert.equal(parent.kind, "blood");
	assert.equal(peer.kind, "blood");
	assert.equal(peer.nearest(a, 2), 0);
	assert.equal(other.resident.nearest(a, 2), 0);
	assert.equal(other.resident.kind, "blood");
	assert.equal(other.stats.copies, 2);
});

it("refreshes detached memory views without recopying resident input or invalidating earlier output", async (t) => {
	const { instance } = await WebAssembly.instantiate(bytes);
	const memory = instance.exports.memory;
	assert.ok(memory instanceof WebAssembly.Memory);
	t.mock.method(WebAssembly, "instantiate", async () => ({ instance }));
	const { resident, parent, stats } = await fixture();
	const times = Float64Array.of(0, 10, 20, 30);
	const values = Float64Array.of(4, NaN, 1, 3);
	const previous = resident.extrema(times, values, 0, 40, 1);
	const old = memory.buffer;
	memory.grow(1);
	assert.equal(old.byteLength, 0);
	const copies = stats.copies;
	assert.deepEqual(resident.extrema(times, values, 10, 40, 1), Int32Array.of(2, 3));
	assert.equal(stats.copies, copies);
	assert.equal(parent.nearest(times, 15), 1);
	const large = new Float64Array(maxBloodRows).fill(3);
	parent.intervals(large, large, 0, 4);
	assert.deepEqual(resident.extrema(times, values, 0, 40, 1), Int32Array.of(0, -1, 2, 3));
	assert.deepEqual(previous, Int32Array.of(0, -1, 2, 3));
	assert.equal(resident.kind, "blood");
	assert.equal(stats.fallbacks, 0);
});

it("after a resident trap all wrappers of just that instance stay in JS and never re-enter Wasm", async (t) => {
	const healthy = await fixture();
	const { instance } = await WebAssembly.instantiate(bytes);
	let entries = 0;
	const exports = {
		...instance.exports,
		nearest() {
			entries++;
			throw new WebAssembly.RuntimeError("fixture");
		},
	};
	t.mock.method(WebAssembly, "instantiate", async () => ({ instance: { exports } }));
	const { parent, resident } = await fixture();
	const sibling = parent.resident!();
	const times = Float64Array.of(0, 5, 10);
	const previous = resident.extrema(times, times, 0, 11, 2);
	assert.equal(resident.kind, "blood");
	assert.equal(resident.nearest(times, 7), 1);
	for (const engine of [resident, sibling, parent]) {
		assert.equal(engine.kind, "js");
		assert.equal(engine.nearest(times, 8), 2);
		same(engine.combine!("sum", [times, times]), Float64Array.of(0, 10, 20));
	}
	assert.deepEqual(previous, Int32Array.of(0, 1, 2));
	assert.equal(entries, 1);
	assert.equal(healthy.resident.nearest(times, 8), 2);
	assert.equal(healthy.resident.kind, "blood");
});

it("wipes live input and output slots on reset, disposal and a partially written kernel trap", async (t) => {
	const { instance } = await WebAssembly.instantiate(bytes);
	const { memory, summary } = instance.exports;
	assert.ok(memory instanceof WebAssembly.Memory);
	assert.ok(typeof summary === "function");
	let input = 0,
		scratch = 0,
		partial = 0;
	const exports = {
		...instance.exports,
		summary(ptr: number, n: number, out: number, count: number) {
			input = ptr;
			scratch = out;
			return summary(ptr, n, out, count);
		},
		combine(_a: number, _n: number, _b: number, _m: number, _op: number, out: number) {
			partial = out;
			new Float64Array(memory.buffer, out, 1)[0] = 73;
			throw new WebAssembly.RuntimeError("after first write");
		},
	};
	t.mock.method(WebAssembly, "instantiate", async () => ({ instance: { exports } }));
	const { resident, parent } = await fixture();
	const v = Float64Array.of(13, 27, -8);
	const slot = (ptr: number) => [...new Float64Array(memory.buffer, ptr, 3)];
	for (const action of ["reset", "dispose"] as const) {
		const view = action === "reset" ? resident : parent.resident!();
		view.summary!(v, 0, 3);
		assert.ok(input && scratch);
		assert.deepEqual(slot(input), [13, 27, -8]);
		assert.deepEqual(slot(scratch), [13, -8, 27]);
		view[action]!();
		assert.deepEqual(slot(input), [0, 0, 0]);
		assert.deepEqual(slot(scratch), [0, 0, 0]);
	}
	resident.summary!(v, 0, 3);
	same(resident.combine!("sum", [v, v]), Float64Array.of(26, 54, -16));
	assert.equal(parent.kind, "js");
	assert.ok(partial);
	for (const ptr of [input, scratch, partial]) assert.deepEqual(slot(ptr), [0, 0, 0]);
	assert.deepEqual([...v], [13, 27, -8]);
});

it("a failed scratch growth falls back for the current operation and cannot retry the allocator", async (t) => {
	const { instance } = await WebAssembly.instantiate(bytes);
	const allocate = instance.exports.blood_alloc;
	assert.ok(typeof allocate === "function");
	let refuse = false,
		denials = 0;
	const exports = {
		...instance.exports,
		blood_alloc(size: number, alignment: number) {
			if (!refuse) return allocate(size, alignment);
			denials++;
			return 0;
		},
	};
	t.mock.method(WebAssembly, "instantiate", async () => ({ instance: { exports } }));
	const { parent, resident } = await fixture();
	const small = Float64Array.of(1, 4);
	assert.equal(resident.nearest(small, 3), 1);
	refuse = true;
	const large = Float64Array.from({ length: maxBloodRows }, (_, i) => i);
	assert.deepEqual(resident.range(large, 250, 1200), [250, 1200]);
	assert.equal(parent.kind, "js");
	assert.equal(parent.nearest(large, 733), 733);
	assert.equal(denials, 1);
});

it("older kernel modules use JS for unsupported operations without losing native searches", async (t) => {
	const { instance } = await WebAssembly.instantiate(bytes);
	const exports = { ...instance.exports, summary: undefined, combine: undefined };
	t.mock.method(WebAssembly, "instantiate", async () => ({ instance: { exports } }));
	const { resident, stats } = await fixture();
	const v = Float64Array.of(1, 2, 3);
	assert.deepEqual(resident.summary!(v, 0, 3), { first: 1, min: 1, max: 3 });
	same(resident.combine!("percent", [v, v]), Float64Array.of(100, 100, 100));
	assert.equal(stats.fallbacks, 2);
	assert.equal(resident.nearest(v, 2), 1);
	assert.deepEqual(resident.range(v, 2, 3), [1, 2]);
	assert.equal(stats.fallbacks, 2);
	assert.equal(resident.kind, "blood");
});
