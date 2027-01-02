export interface Summary {
	first: number | undefined;
	min: number | undefined;
	max: number | undefined;
}
export type Operation = "sum" | "difference" | "ratio" | "percent";
/** Optional instrumentation for parity checks; counters are shared by the instance's views. */
export interface EngineStats {
	copies: number;
	hits: number;
	overflows: number;
	fallbacks: number;
}

/** Sorted finite epoch milliseconds, [from, to). All answers refer to the original columns. */
export interface Engine {
	readonly kind: "blood" | "js";
	/** New dataset view. Inputs (including reused outputs) must be immutable until reset or disposal. */
	resident?(): Engine;
	/** Forget the current dataset before mutating any of its columns. */
	reset?(): void;
	/** Forget the dataset and permanently switch this view, not its parent, to JS. */
	dispose?(): void;
	/** First finite value and finite bounds of the index slice [start,end). */
	summary?(values: Float64Array, start: number, end: number): Summary;
	/** Aligned columns (2–16 for sum, 2 otherwise). Missing/unsafe inputs and intermediates produce NaN. */
	combine?(op: Operation, inputs: readonly Float64Array[]): Float64Array;
	/** First/min/max/last per pixel, in source order. -1 separates runs interrupted by missing (NaN) samples. */
	extrema(times: Float64Array, values: Float64Array, from: number, to: number, width: number): Int32Array;
	/** Earlier on ties; -1 if empty. */
	nearest(times: Float64Array, time: number): number;
	range(times: Float64Array, from: number, to: number): [number, number];
	/** Also includes instantaneous events. Span order need not be chronological. */
	intervals(starts: Float64Array, ends: Float64Array, from: number, to: number): Int32Array;
}

function bound(times: Float64Array, target: number): number {
	let lo = 0;
	let hi = times.length;
	while (lo < hi) {
		const mid = lo + Math.floor((hi - lo) / 2);
		if (times[mid] < target) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function checkPair(a: Float64Array, b: Float64Array): void {
	if (a.length !== b.length) throw new RangeError("Strata: mismatched column lengths");
}

function checkSlice(values: Float64Array, start: number, end: number) {
	if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || end > values.length)
		throw new RangeError("Strata: invalid column slice");
}
function summary(values: Float64Array, start: number, end: number): Summary {
	checkSlice(values, start, end);
	let first: number | undefined;
	let min = Infinity;
	let max = -Infinity;
	for (let i = start; i < end; i++) {
		const v = values[i];
		if (!Number.isFinite(v)) continue;
		first ??= v;
		if (v < min) min = v;
		if (v > max) max = v;
	}
	return { first, min: first === undefined ? undefined : min, max: first === undefined ? undefined : max };
}
const codes = { sum: 0, difference: 1, ratio: 2, percent: 3 };
function checkInputs(op: Operation, inputs: readonly Float64Array[]) {
	if (!Object.hasOwn(codes, op) || inputs.length < 2 || inputs.length > 16 || (op !== "sum" && inputs.length !== 2))
		throw new RangeError("Strata: invalid operation or arity");
	for (let i = 1; i < inputs.length; i++) checkPair(inputs[0], inputs[i]);
	return inputs[0].length;
}
const safe = (value: number) => Math.abs(value) <= Number.MAX_SAFE_INTEGER;
function combine(op: Operation, inputs: readonly Float64Array[]) {
	const out = new Float64Array(checkInputs(op, inputs));
	for (let row = 0; row < out.length; row++) {
		let v = inputs[0][row];
		for (let i = 1; i < inputs.length; i++) {
			const b = inputs[i][row];
			if (!safe(v) || !safe(b)) {
				v = NaN;
				break;
			}
			switch (op) {
				case "sum":
					v += b;
					break;
				case "difference":
					v -= b;
					break;
				case "ratio":
					v /= b;
					break;
				case "percent":
					v = (v / b) * 100;
					break;
			}
		}
		out[row] = safe(v) ? v : NaN;
	}
	return out;
}

export const jsEngine: Engine & { summary: typeof summary; combine: typeof combine } = {
	summary,
	combine,
	kind: "js",
	nearest(times, time) {
		const i = bound(times, time);
		if (i === times.length) return i - 1;
		return i > 0 && time - times[i - 1] <= times[i] - time ? i - 1 : i;
	},
	range(times, from, to) {
		const start = bound(times, from);
		return [start, to > from ? bound(times, to) : start];
	},
	intervals(starts, ends, from, to) {
		checkPair(starts, ends);
		if (!(to > from)) return new Int32Array();
		const out = new Int32Array(starts.length);
		let n = 0;
		for (let i = 0; i < starts.length; i++) {
			if (starts[i] < to && (ends[i] > from || starts[i] >= from)) out[n++] = i;
		}
		return out.subarray(0, n);
	},
	extrema(times, values, from, to, width) {
		checkPair(times, values);
		const [start, stop] = jsEngine.range(times, from, to);
		const out = new Int32Array(stop - start);
		let n = 0;
		let gap = false;
		const pixel = (i: number) => Math.floor(((times[i] - from) / (to - from)) * width);
		for (let i = start; i < stop;) {
			if (!Number.isFinite(values[i])) {
				gap = n > 0;
				i++;
				continue;
			}
			if (gap) out[n++] = -1;
			gap = false;
			const first = i;
			let low = i;
			let high = i;
			const x = pixel(i++);
			while (i < stop && Number.isFinite(values[i]) && pixel(i) === x) {
				if (values[i] < values[low]) low = i;
				if (values[i] > values[high]) high = i;
				i++;
			}
			out[n++] = first;
			const a = Math.min(low, high);
			const b = Math.max(low, high);
			if (a > first) out[n++] = a;
			if (b > a) out[n++] = b;
			if (i - 1 > b) out[n++] = i - 1;
		}
		return out.subarray(0, n);
	},
};

// Blood's wasm32 ABI passes a slice as (byte address, element count). No host imports.
interface Kernels extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	__wasm_call_ctors(): void;
	blood_alloc(bytes: number, alignment: number): number;
	blood_free(ptr: number, bytes: number): void;
	summary(ptr: number, n: number, out: number, count: number): number;
	combine(a: number, n: number, b: number, m: number, op: number, out: number, count: number): number;
	bound(ptr: number, length: number, target: number): number;
	nearest(ptr: number, length: number, target: number): number;
	intervals(a: number, n: number, b: number, m: number, from: number, to: number, out: number, count: number): number;
	extrema(
		a: number,
		n: number,
		b: number,
		m: number,
		from: number,
		to: number,
		width: number,
		out: number,
		count: number,
	): number;
}

// Inputs are byte-addressed, not retained views: either allocation can grow
// memory, detaching every previous view of the Wasm heap. Calls are synchronous
// and the kernels neither allocate nor call back into JS.
export const maxBloodRows = 65_536;
const arenaElements = 2 * maxBloodRows;

export async function bloodEngine(bytes: ArrayBuffer, stats?: EngineStats): Promise<Engine> {
	const { instance } = await WebAssembly.instantiate(bytes);
	const wasm = instance.exports as Kernels;
	wasm.__wasm_call_ctors();
	let failed = false;
	function alloc(size: number) {
		const ptr = wasm.blood_alloc(size, 16) >>> 0;
		if (!ptr) throw new RangeError("Strata: Wasm allocation failed");
		return ptr;
	}
	// One shared scratch block: two f64 inputs, one f64 or i32 output.
	// Multi-column sums alternate the first and last slots; never alias a kernel input.
	let capacity = 256;
	let scratch = alloc(capacity * 24);
	let heap = new Float64Array(wasm.memory.buffer);
	// One lazy arena per instance. A different resident view starts a new
	// dataset. Baseline calls only touch scratch and never evict the arena.
	let owner: symbol | undefined;
	let arena = 0;
	let used = 0;
	let columns = new WeakMap<Float64Array, number>();
	function clear() {
		// Even after a trap we can wipe our live allocations from JS without
		// re-entering Wasm. A partial result may extend past the last committed offset.
		const current = new Float64Array(wasm.memory.buffer);
		if (arena) current.fill(0, arena / 8, arena / 8 + (failed ? arenaElements : used));
		if (scratch) current.fill(0, scratch / 8, scratch / 8 + capacity * 3);
		owner = undefined;
		columns = new WeakMap();
		used = 0;
	}
	function prepare(n: number, dataset: symbol | undefined) {
		if (dataset && dataset !== owner) {
			if (owner) clear();
			if (!arena) arena = alloc(arenaElements * 8);
			owner = dataset;
		}
		if (n > capacity) {
			new Float64Array(wasm.memory.buffer, scratch, capacity * 3).fill(0);
			wasm.blood_free(scratch, capacity * 24);
			scratch = 0;
			capacity = 2 ** Math.ceil(Math.log2(n));
			scratch = alloc(capacity * 24);
		}
		if (heap.buffer !== wasm.memory.buffer) heap = new Float64Array(wasm.memory.buffer);
	}
	function view(dataset?: symbol): Engine {
		let disposed = false;
		function reset() {
			if (dataset && owner === dataset) clear();
		}
		function input(column: Float64Array, slot: number) {
			let ptr = scratch + slot * capacity * 8;
			if (dataset && column.length) {
				const saved = columns.get(column);
				if (saved !== undefined) {
					if (stats) stats.hits++;
					return saved;
				}
				if (used + column.length <= arenaElements) {
					ptr = arena + used * 8;
					used += column.length;
					columns.set(column, ptr);
				} else if (stats) stats.overflows++;
			}
			heap.set(column, ptr / 8);
			if (stats) stats.copies++;
			return ptr;
		}
		function run<T>(n: number, kernel: () => T, fallback: () => T, available = true): T {
			if (!failed && !disposed && n <= maxBloodRows && available) {
				try {
					prepare(n, dataset);
					return kernel();
				} catch {
					// A trap poisons the entire instance, including all sibling views.
					failed = true;
					clear();
				}
			}
			if (stats) stats.fallbacks++;
			return fallback();
		}
		function read(out: number, count: number, n: number) {
			if (count < 0 || count > n) throw new RangeError("Strata: invalid kernel result");
			return new Int32Array(wasm.memory.buffer, out, count).slice();
		}
		return {
			get kind() {
				return failed || disposed ? "js" : "blood";
			},
			...(dataset
				? {
						reset,
						dispose() {
							reset();
							disposed = true;
						},
					}
				: { resident: () => view(Symbol()) }),
			nearest(times, time) {
				const n = times.length;
				return run(
					n,
					() => wasm.nearest(input(times, 0), n, time),
					() => jsEngine.nearest(times, time),
				);
			},
			range(times, from, to) {
				const n = times.length;
				return run<[number, number]>(
					n,
					() => {
						const ptr = input(times, 0);
						const start = wasm.bound(ptr, n, from);
						return [start, to > from ? wasm.bound(ptr, n, to) : start];
					},
					() => jsEngine.range(times, from, to),
				);
			},
			intervals(starts, ends, from, to) {
				checkPair(starts, ends);
				if (!(to > from)) return new Int32Array();
				const n = starts.length;
				return run(
					n,
					() => {
						const out = scratch + capacity * 16;
						return read(out, wasm.intervals(input(starts, 0), n, input(ends, 1), n, from, to, out, n), n);
					},
					() => jsEngine.intervals(starts, ends, from, to),
				);
			},
			extrema(times, values, from, to, width) {
				checkPair(times, values);
				const n = times.length;
				return run(
					n,
					() => {
						const out = scratch + capacity * 16;
						return read(out, wasm.extrema(input(times, 0), n, input(values, 1), n, from, to, width, out, n), n);
					},
					() => jsEngine.extrema(times, values, from, to, width),
				);
			},
			summary(values, start, end) {
				checkSlice(values, start, end);
				return run(
					values.length,
					() => {
						const out = scratch + capacity * 16;
						const count = wasm.summary(input(values, 0) + start * 8, end - start, out, 3);
						const i = out / 8;
						return count
							? { first: heap[i], min: heap[i + 1], max: heap[i + 2] }
							: { first: undefined, min: undefined, max: undefined };
					},
					() => summary(values, start, end),
					typeof wasm.summary === "function",
				);
			},
			combine(op, inputs) {
				const n = checkInputs(op, inputs);
				return run(
					n,
					() => {
						let left = input(inputs[0], 0);
						for (let i = 1; i < inputs.length; i++) {
							const right = input(inputs[i], 1);
							const keep = dataset && n > 0 && i === inputs.length - 1 && used + n <= arenaElements;
							const out = keep ? arena + used * 8 : i % 2 === 1 ? scratch + capacity * 16 : scratch;
							if (wasm.combine(left, n, right, n, codes[op], out, n) !== n)
								throw new RangeError("Strata: invalid kernel result");
							left = out;
							if (keep) {
								const result = heap.slice(out / 8, out / 8 + n);
								columns.set(result, out);
								used += n;
								return result;
							}
						}
						return heap.slice(left / 8, left / 8 + n);
					},
					() => combine(op, inputs),
					typeof wasm.combine === "function",
				);
			},
		};
	}
	return view();
}

/** A missing asset or a browser that disallows WebAssembly must not hide the evidence. */
export async function fetchEngine(url: string, signal?: AbortSignal): Promise<Engine> {
	try {
		const response = await fetch(url, { cache: "force-cache", mode: "same-origin", redirect: "error", signal });
		if (response.ok) return await bloodEngine(await response.arrayBuffer());
	} catch {
		return jsEngine;
	}
	return jsEngine;
}
