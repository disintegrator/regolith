export interface Summary {
	first: number | undefined;
	min: number | undefined;
	max: number | undefined;
}
export interface Aggregate {
	peak: number | undefined;
	count: number;
	sum: number | undefined;
	mean: number | undefined;
}
export type Operation = "sum" | "difference" | "ratio" | "percent";
/** Optional instrumentation for parity checks; counters are shared by the instance's views. */
export interface EngineStats {
	copies: number;
	hits: number;
	overflows: number;
	fallbacks: number;
	aggregates?: number;
	topKs?: number;
	joins?: number;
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
	/** Finite rows of [start,end). Empty or unsafe sums also omit the mean. */
	aggregate?(values: Float64Array, start: number, end: number): Aggregate;
	/** Descending finite scores, ties by source index. Temporary scores may change between calls. */
	topK?(scores: Float64Array, k: number): Int32Array;
	/** Exact left join of distinct, ascending timestamps after offsets. No match yields NaN. */
	join?(
		op: Operation,
		leftTimes: Float64Array,
		leftValues: Float64Array,
		rightTimes: Float64Array,
		rightValues: Float64Array,
	): Float64Array;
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
function aggregate(values: Float64Array, start: number, end: number): Aggregate {
	checkSlice(values, start, end);
	let peak = -Infinity,
		count = 0,
		sum = 0;
	for (let i = start; i < end; i++) {
		const x = values[i];
		if (!Number.isFinite(x)) continue;
		count++;
		if (x > peak) peak = x;
		// Poison an unsafe partial sum even if later terms could cancel it.
		sum += x;
		if (!safe(x) || !safe(sum)) sum = NaN;
	}
	const valid = count > 0 && safe(sum);
	return {
		peak: count ? peak : undefined,
		count,
		sum: valid ? sum : undefined,
		mean: valid ? sum / count : undefined,
	};
}
function limit(scores: Float64Array, k: number) {
	if (!Number.isSafeInteger(k) || k < 0) throw new RangeError("Strata: invalid top-k size");
	return Math.min(scores.length, k);
}
function topK(scores: Float64Array, k: number) {
	const size = limit(scores, k);
	if (!size) return new Int32Array();
	// Keep small rankings in order without allocating an index per candidate.
	// Use a stable sort for larger requests to avoid quadratic insertion costs.
	if (size > 32) {
		const indices: number[] = [];
		for (let i = 0; i < scores.length; i++) if (Number.isFinite(scores[i])) indices.push(i);
		indices.sort((a, b) => scores[b] - scores[a]);
		return Int32Array.from(indices.slice(0, size));
	}
	const best = new Int32Array(size);
	let count = 0;
	for (let i = 0; i < scores.length; i++) {
		const value = scores[i];
		if (!Number.isFinite(value) || (count === size && value <= scores[best[size - 1]])) continue;
		let pos = Math.min(count, size - 1);
		while (pos > 0 && value > scores[best[pos - 1]]) {
			best[pos] = best[pos - 1];
			pos--;
		}
		best[pos] = i;
		if (count < size) count++;
	}
	return best.subarray(0, count);
}
function arithmetic(op: Operation, a: number, b: number) {
	if (!safe(a) || !safe(b)) return NaN;
	let value: number;
	switch (op) {
		case "sum":
			value = a + b;
			break;
		case "difference":
			value = a - b;
			break;
		case "ratio":
			value = a / b;
			break;
		case "percent":
			value = (a / b) * 100;
			break;
	}
	return safe(value) ? value : NaN;
}
function combine(op: Operation, inputs: readonly Float64Array[]) {
	const out = new Float64Array(checkInputs(op, inputs));
	for (let row = 0; row < out.length; row++) {
		let value = inputs[0][row];
		for (let i = 1; i < inputs.length; i++) value = arithmetic(op, value, inputs[i][row]);
		out[row] = value;
	}
	return out;
}
function checkJoin(
	op: Operation,
	leftTimes: Float64Array,
	leftValues: Float64Array,
	rightTimes: Float64Array,
	rightValues: Float64Array,
) {
	if (!Object.hasOwn(codes, op)) throw new RangeError("Strata: invalid operation");
	checkPair(leftTimes, leftValues);
	checkPair(rightTimes, rightValues);
}
function join(
	op: Operation,
	leftTimes: Float64Array,
	leftValues: Float64Array,
	rightTimes: Float64Array,
	rightValues: Float64Array,
) {
	checkJoin(op, leftTimes, leftValues, rightTimes, rightValues);
	const out = new Float64Array(leftTimes.length);
	let right = 0;
	for (let i = 0; i < out.length; i++) {
		const at = leftTimes[i];
		while (right < rightTimes.length && rightTimes[right] < at) right++;
		if (right < rightTimes.length && rightTimes[right] === at) {
			out[i] = arithmetic(op, leftValues[i], rightValues[right]);
			right++;
		} else out[i] = NaN;
	}
	return out;
}

export const jsEngine: Engine & Required<Pick<Engine, "summary" | "combine" | "aggregate" | "topK" | "join">> = {
	aggregate,
	topK,
	join,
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
	reduce(ptr: number, n: number, out: number, count: number): number;
	topk(scores: number, n: number, out: number, k: number): number;
	join(
		a: number,
		n: number,
		b: number,
		m: number,
		c: number,
		r: number,
		d: number,
		s: number,
		op: number,
		out: number,
		count: number,
	): number;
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
	// Joins need two more input slots only on a nonresident right-hand side.
	// Neither aliases the output nor the left-hand inputs. At most 1 MiB.
	let extra = 0,
		extraCapacity = 0;
	function rightSlot(n: number, slot: number) {
		if (n > extraCapacity) {
			if (extra) {
				heap.fill(0, extra / 8, extra / 8 + extraCapacity * 2);
				wasm.blood_free(extra, extraCapacity * 16);
				extra = 0;
			}
			extraCapacity = 2 ** Math.ceil(Math.log2(n));
			extra = alloc(extraCapacity * 16);
			if (heap.buffer !== wasm.memory.buffer) heap = new Float64Array(wasm.memory.buffer);
		}
		return extra + slot * extraCapacity * 8;
	}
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
		if (extra) current.fill(0, extra / 8, extra / 8 + extraCapacity * 2);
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
		function input(column: Float64Array, slot: 0 | 1 | 2 | 3) {
			if (!column.length) return scratch;
			let ptr: number | undefined;
			if (dataset) {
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
			ptr ??= slot < 2 ? scratch + slot * capacity * 8 : rightSlot(column.length, slot - 2);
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
			if (!Number.isInteger(count) || count < 0 || count > n) throw new RangeError("Strata: invalid kernel result");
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
			aggregate(values, start, end) {
				checkSlice(values, start, end);
				return run(
					values.length,
					() => {
						const out = scratch + capacity * 16;
						const count = wasm.reduce(input(values, 0) + start * 8, end - start, out, 3);
						if (!Number.isInteger(count) || count < 0 || count > end - start)
							throw new RangeError("Strata: invalid kernel result");
						if (stats) stats.aggregates = (stats.aggregates ?? 0) + 1;
						const i = out / 8;
						const valid = count > 0 && safe(heap[i]);
						return {
							peak: count ? heap[i + 2] : undefined,
							count,
							sum: valid ? heap[i] : undefined,
							mean: valid ? heap[i + 1] : undefined,
						};
					},
					() => aggregate(values, start, end),
					typeof wasm.reduce === "function",
				);
			},
			topK(scores, k) {
				const size = limit(scores, k);
				return run(
					scores.length,
					() => {
						// A score vector is per query, not part of the immutable dataset.
						heap.set(scores, scratch / 8);
						if (stats) stats.copies++;
						const out = scratch + capacity * 16;
						const result = read(out, wasm.topk(scratch, scores.length, out, size), size);
						if (stats) stats.topKs = (stats.topKs ?? 0) + 1;
						return result;
					},
					() => topK(scores, k),
					typeof wasm.topk === "function",
				);
			},
			join(op, leftTimes, leftValues, rightTimes, rightValues) {
				checkJoin(op, leftTimes, leftValues, rightTimes, rightValues);
				const n = leftTimes.length,
					m = rightTimes.length;
				return run(
					Math.max(n, m),
					() => {
						const lt = input(leftTimes, 0),
							lv = input(leftValues, 1),
							rt = input(rightTimes, 2),
							rv = input(rightValues, 3);
						const keep = dataset && n > 0 && used + n <= arenaElements;
						const out = keep ? arena + used * 8 : scratch + capacity * 16;
						if (wasm.join(lt, n, lv, n, rt, m, rv, m, codes[op], out, n) !== n)
							throw new RangeError("Strata: invalid kernel result");
						const result = heap.slice(out / 8, out / 8 + n);
						if (keep) {
							columns.set(result, out);
							used += n;
						}
						if (stats) stats.joins = (stats.joins ?? 0) + 1;
						return result;
					},
					() => join(op, leftTimes, leftValues, rightTimes, rightValues),
					typeof wasm.join === "function",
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
