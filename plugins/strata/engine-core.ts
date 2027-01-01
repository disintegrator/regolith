/** Sorted finite epoch milliseconds, [from, to). All answers refer to the original columns. */
export interface Engine {
	readonly kind: "blood" | "js";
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

export const jsEngine: Engine = {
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

// One reusable block with two f64 inputs and one i32 output. No kernel allocates,
// yields, or calls back into JS. Copy results before the next call can reuse the block.
export const maxBloodRows = 65_536;

function scratch(wasm: Kernels, capacity: number) {
	const bytes = capacity * 20;
	const a = wasm.blood_alloc(bytes, 16) >>> 0;
	if (a === 0) throw new RangeError("Strata: Wasm allocation failed");
	const b = a + capacity * 8;
	const out = b + capacity * 8;
	// Allocating can grow memory and detach all previous views.
	const buffer = wasm.memory.buffer;
	const result = new Int32Array(buffer, out, capacity);
	return {
		capacity,
		a,
		b,
		out,
		first: new Float64Array(buffer, a, capacity),
		second: new Float64Array(buffer, b, capacity),
		read(count: number) {
			return result.slice(0, count);
		},
		free() {
			wasm.blood_free(a, bytes);
		},
	};
}

export async function bloodEngine(bytes: ArrayBuffer): Promise<Engine> {
	const { instance } = await WebAssembly.instantiate(bytes);
	const wasm = instance.exports as Kernels;
	wasm.__wasm_call_ctors();
	let block = scratch(wasm, 256);
	let failed = false;

	function run<T>(
		first: Float64Array,
		second: Float64Array | undefined,
		kernel: (s: typeof block, n: number) => T,
		fallback: () => T,
	): T {
		if (second) checkPair(first, second);
		const n = first.length;
		if (failed || n > maxBloodRows) return fallback();
		try {
			if (n > block.capacity) {
				block.free();
				block = scratch(wasm, 2 ** Math.ceil(Math.log2(n)));
			}
			block.first.set(first);
			if (second) block.second.set(second);
			return kernel(block, n);
		} catch {
			// Blood forbids re-entry after a trap. Never reuse that instance.
			failed = true;
			return fallback();
		}
	}

	return {
		get kind(): Engine["kind"] {
			return failed ? "js" : "blood";
		},
		nearest(times, time) {
			return run(
				times,
				undefined,
				(s, n) => wasm.nearest(s.a, n, time),
				() => jsEngine.nearest(times, time),
			);
		},
		range(times, from, to) {
			return run<[number, number]>(
				times,
				undefined,
				(s, n) => {
					const start = wasm.bound(s.a, n, from);
					return [start, to > from ? wasm.bound(s.a, n, to) : start];
				},
				() => jsEngine.range(times, from, to),
			);
		},
		intervals(starts, ends, from, to) {
			return run(
				starts,
				ends,
				(s, n) => (to > from ? s.read(wasm.intervals(s.a, n, s.b, n, from, to, s.out, n)) : new Int32Array()),
				() => jsEngine.intervals(starts, ends, from, to),
			);
		},
		extrema(times, values, from, to, width) {
			return run(
				times,
				values,
				(s, n) => s.read(wasm.extrema(s.a, n, s.b, n, from, to, width, s.out, n)),
				() => jsEngine.extrema(times, values, from, to, width),
			);
		},
	};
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
