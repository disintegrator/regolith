/**
 * Synthetic delta protocol only. No current Strata feed supplies these guarantees:
 * a stable numeric series order and membership, absolute minute ticks, authoritative
 * replacements (including explicit gaps), and complete delivery for one dataset.
 * Never infer patches from a partial or complete MCP snapshot. Drop the query on
 * a source/scope change; no shared storage, history outside the ring, or tool access.
 */
import { type Aggregate, type Engine, jsEngine } from "../engine-core.ts";

export type Patch = { tick: number; series: number; value: number | null };
const stale = 65535; // count marker, greater than the maximum group size

function allocate(series: number, members: number, width: number) {
	const groups = series / members;
	const buckets = groups * width;
	return {
		values: new Float64Array(series * width).fill(NaN),
		counts: new Uint16Array(buckets),
		sums: new Float64Array(buckets),
		peaks: new Float64Array(buckets).fill(-Infinity),
		dirty: new Uint8Array(groups),
		scores: new Float64Array(groups).fill(NaN),
		ordered: new Float64Array(members * width),
	};
}

type Storage = ReturnType<typeof allocate>;
const empty = (): Aggregate => ({ count: 0, peak: undefined, sum: undefined, mean: undefined });

/** Group g owns consecutive series [g*members,(g+1)*members). Rank by finite
 * sample-weighted mean descending, ties by group number. Width is in minutes.
 * Backwards movement starts empty; an advance expires every departed slot.
 * Within [end-width,end), omitted cells persist, null clears, last patch wins.
 * A correction outside that window is a protocol error, not a ring alias.
 * Bounds: 10k series, 1k ticks, 1M raw cells, 32,768 patches per update.
 * Storage: 8 bytes/cell, 18 per group-tick, one group of scratch plus O(groups).
 * An advance visits all group-ticks. A correction revisits only touched groups;
 * fractional or large inputs may require rescanning every sample in those groups.
 */
export class RollingQuery {
	readonly #series: number;
	readonly #members: number;
	readonly #width: number;
	readonly #limit: number;
	readonly #results: Aggregate[];
	#storage?: Storage;
	#end?: number;
	constructor(series: number, members: number, width: number) {
		if (
			!Number.isInteger(series) ||
			series < 1 ||
			series > 10000 ||
			!Number.isInteger(members) ||
			members < 1 ||
			series % members !== 0 ||
			!Number.isInteger(width) ||
			width < 1 ||
			width > 1000 ||
			series * width > 1000000
		)
			throw new RangeError("Invalid or oversized rolling window");
		this.#series = series;
		this.#members = members;
		this.#width = width;
		this.#limit = Math.floor(Number.MAX_SAFE_INTEGER / (width * members));
		this.#results = Array.from({ length: series / members }, empty);
		this.#storage = allocate(series, members, width);
	}
	get bufferBytes() {
		return this.#storage ? Object.values(this.#storage).reduce((total, array) => total + array.byteLength, 0) : 0;
	}
	#active() {
		if (!this.#storage) throw new Error("Disposed query");
		return this.#storage;
	}
	dispose() {
		if (this.#storage) for (const column of Object.values(this.#storage)) column.fill(0);
		this.#storage = undefined;
		this.#end = undefined;
		this.#results.length = 0;
	}
	summary(group: number) {
		this.#active();
		if (!Number.isInteger(group) || group < 0 || group >= this.#results.length) throw new RangeError("Unknown group");
		return { ...this.#results[group] };
	}
	top(k: number, engine: Engine = jsEngine) {
		const { scores } = this.#active();
		return (engine.topK ?? jsEngine.topK)(scores, k);
	}
	update(end: number, patches: readonly Patch[], engine: Engine = jsEngine) {
		const data = this.#active();
		const width = this.#width;
		const members = this.#members;
		if (!Number.isSafeInteger(end) || end < width || patches.length > 32768)
			throw new RangeError("Invalid tick or oversized batch");
		// Validate the entire synthetic batch before expiring or writing any slot.
		for (const { tick, series, value } of patches) {
			if (
				!Number.isInteger(tick) ||
				tick < end - width ||
				tick >= end ||
				!Number.isInteger(series) ||
				series < 0 ||
				series >= this.#series ||
				(value !== null && !Number.isFinite(value))
			)
				throw new RangeError("Invalid rolling patch");
		}
		const { values, counts, sums, peaks, dirty, scores } = data;
		const previous = this.#end;
		if (previous !== undefined && end !== previous) {
			if (end < previous || end - previous >= width) {
				values.fill(NaN);
				counts.fill(0);
				sums.fill(0);
				peaks.fill(-Infinity);
			} else {
				for (let tick = previous; tick < end; tick++) {
					for (let bucket = tick % width; bucket < counts.length; bucket += width) {
						values.fill(NaN, bucket * members, (bucket + 1) * members);
						counts[bucket] = sums[bucket] = 0;
						peaks[bucket] = -Infinity;
					}
				}
			}
			dirty.fill(1);
		}
		for (const { tick, series, value } of patches) {
			const group = Math.floor(series / members);
			const bucket = group * width + (tick % width);
			values[bucket * members + (series % members)] = value ?? NaN;
			counts[bucket] = stale;
			dirty[group] = 1;
		}
		this.#end = end;
		// Only the parent Blood engine copies mutable inputs on every aggregate call.
		// A resident view must not cache the reusable scratch column by identity.
		const aggregate = engine.resident && engine.aggregate ? engine.aggregate : jsEngine.aggregate;
		for (let group = 0; group < dirty.length; group++) {
			if (!dirty[group]) continue;
			dirty[group] = 0;
			const result = this.#reduce(data, group, end % width, aggregate);
			this.#results[group] = result;
			scores[group] = result.mean ?? NaN;
		}
		data.ordered.fill(0);
	}

	// Cache only bucket folds provably interchangeable with the exact chronological
	// +0 left fold: every operand is integral and even the worst absolute prefix
	// fits MAX_SAFE_INTEGER. Never subtract a departing sample from a floating sum.
	#reduce(data: Storage, group: number, oldest: number, aggregate: typeof jsEngine.aggregate): Aggregate {
		const { values, counts, sums, peaks, ordered } = data;
		const base = group * this.#width;
		let count = 0,
			sum = 0,
			peak = -Infinity;
		for (let i = 0; i < this.#width; i++) {
			const b = base + ((oldest + i) % this.#width);
			if (counts[b] === stale) {
				let n = 0,
					total = 0,
					high = -Infinity;
				const start = b * this.#members;
				for (let j = start; j < start + this.#members; j++) {
					const v = values[j];
					if (Number.isNaN(v)) continue;
					n++;
					if (v > high) high = v;
					total += Number.isInteger(v) && Math.abs(v) <= this.#limit ? v : NaN;
				}
				counts[b] = n;
				sums[b] = total;
				peaks[b] = high;
			}
			count += counts[b];
			sum += sums[b];
			if (peaks[b] > peak) peak = peaks[b];
		}
		if (!count) return empty();
		if (Number.isNaN(sum)) {
			// A fraction, large value or unsafe intermediate requires the original order,
			// including any later cancellation. Reuse a single group-sized scratch array.
			const from = base * this.#members;
			const split = oldest * this.#members;
			ordered.set(values.subarray(from + split, from + ordered.length));
			ordered.set(values.subarray(from, from + split), ordered.length - split);
			return aggregate(ordered, 0, ordered.length);
		}
		return { count, sum, peak, mean: sum / count };
	}
}
