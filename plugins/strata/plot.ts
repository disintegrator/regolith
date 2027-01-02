import { epochPlus } from "@earendil-works/pi-roam/v1";
import type { Engine } from "./engine-core.ts";
import type { Block, Interval, Series, Unit } from "./model.ts";

type Stream = Series | Block;

/** A board-local, aligned timestamp. A temporary hover doesn't erase a keyboard position. */
export function plotCursor() {
	const listeners = new Set<() => void>();
	let pinned: number | undefined;
	let hover: number | undefined;
	const read = () => hover ?? pinned;
	function move(at?: number, temporary = false) {
		const before = read();
		hover = temporary ? at : undefined;
		if (!temporary) pinned = at;
		if (before !== read()) for (const listener of listeners) listener();
	}
	return {
		buffers: { byStream: new WeakMap<Stream, Buffers>(), clocks: new WeakMap<Block[], Map<string, Float64Array>>() },
		writer: pathWriter(),
		read,
		move,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}
export type PlotCursor = ReturnType<typeof plotCursor>;

export function channels(streams: readonly Stream[], ids?: readonly string[]) {
	if (!ids) return streams;
	const byId = new Map(streams.map((line) => [line.id, line]));
	return ids.flatMap((id) => byId.get(id) ?? []);
}

/** Capture series are immutable. Reuse their two numeric buffers across panels and zooms,
 * never across a fresh series with the same id. Dropping a capture releases its buffers. */
type Buffers = { times: Float64Array; values: Float64Array; projections: Projection[] };
// Blocks aligned to the same grid can share one immutable clock, even when their
// source offsets differ. Each frame owns only the grids it actually uses.
function clockFor(series: Block, buffers: PlotCursor["buffers"], blocks?: Block[]) {
	const aligned = series.start + series.offsetMs;
	const size = series.values.length;
	const key = `${aligned}/${series.stepMs}/${size}`;
	const grids = blocks && buffers.clocks.get(blocks);
	const stored = grids?.get(key);
	if (stored) return stored;
	const times = new Float64Array(size);
	for (let i = 0; i < size; i++) times[i] = aligned + i * series.stepMs;
	if (grids) grids.set(key, times);
	else if (blocks) buffers.clocks.set(blocks, new Map([[key, times]]));
	return times;
}
function buffersFor(series: Stream, buffers: PlotCursor["buffers"], blocks?: Block[]) {
	const existing = buffers.byStream.get(series);
	if (existing) return existing;
	const size = "samples" in series ? series.samples.length : series.values.length;
	let times: Float64Array;
	const values = new Float64Array(size);
	if ("samples" in series) {
		times = new Float64Array(size);
		for (let i = 0; i < size; i++) {
			times[i] = series.samples[i].at + series.offsetMs;
			values[i] = series.samples[i].value ?? NaN;
		}
	} else {
		times = clockFor(series, buffers, blocks);
		for (let i = 0; i < size; i++) {
			values[i] = series.values[i] ?? NaN;
		}
	}
	const result: Buffers = { times, values, projections: [] };
	buffers.byStream.set(series, result);
	return result;
}

/** Only materialize a compact bucket when the inspector or table asks for it. */
export function sourceSample(series: Stream, index: number) {
	return "samples" in series
		? series.samples[index]
		: { at: epochPlus(series.start, index * series.stepMs), value: series.values[index] };
}

export function columns(
	series: Stream,
	engine: Engine,
	{ from, to }: Interval,
	buffers: PlotCursor["buffers"],
	blocks?: Block[],
) {
	const { times, values, projections } = buffersFor(series, buffers, blocks);
	// Aligned half-open buckets overlap iff start < to and start + step > from.
	// Keep the original timestamp even when the viewport cuts through a bucket.
	const [start, end] = engine.range(times, from - series.stepMs + 1, to);
	let first: number | undefined;
	let low = Infinity;
	let high = -Infinity;
	for (let i = start; i < end; i++) {
		const value = values[i];
		if (!Number.isFinite(value)) continue;
		first ??= value;
		if (value < low) low = value;
		if (value > high) high = value;
	}
	return {
		series,
		projections,
		times,
		values,
		start,
		end,
		first,
		min: first === undefined ? undefined : low,
		max: first === undefined ? undefined : high,
		latest: end > start ? sourceSample(series, end - 1) : undefined,
	};
}
export type Line = ReturnType<typeof columns>;

/** Buckets are regular, including explicit null gaps. Lookups never copy columns into a kernel on hover. */
export function sampleAt(line: Line, at: number) {
	const index = (at - line.times[0]) / line.series.stepMs;
	return Number.isInteger(index) && index >= line.start && index < line.end
		? sourceSample(line.series, index)
		: undefined;
}

// Display units only. The engine, cursor, thresholds and exact-value table
// continue to use unrounded source values. Bytes use decimal SI prefixes.
type DisplayUnit = readonly [divisor: number, suffix: string, digits?: number];
const bytes = [" bytes", " kB", " MB", " GB", " TB", " PB", " EB"];
const counts = ["", "k", "M", "B", "T", "Q"];
const durationUnits: readonly DisplayUnit[] = [
	[86400, " d"],
	[3600, " h"],
	[60, " min"],
	[1, " s"],
	[1e-3, " ms"],
	[1e-6, " µs"],
	[1e-9, " ns"],
];

function displayUnit(unit: Unit, magnitude: number, axis: boolean): DisplayUnit {
	if (unit === "%") return [1, "%", 4];
	if (unit === "ms" || unit === "s") {
		// Keep short integer millisecond readings precise in the inspector.
		if (magnitude === 0 || (unit === "ms" && !axis && magnitude >= 1 && magnitude < 10000)) return [1, ` ${unit}`, 4];
		const factor = unit === "ms" ? 1000 : 1;
		const [seconds, label] =
			durationUnits.find(([step]) => magnitude >= step * factor) ?? durationUnits[durationUnits.length - 1];
		return [seconds * factor, label];
	}
	const prefixes = unit === "bytes" ? bytes : counts;
	let power = 0;
	while (power + 1 < prefixes.length && magnitude >= 1000 ** (power + 1)) power++;
	let suffix = prefixes[power];
	if (unit === "per-second") suffix = suffix ? `${suffix}/s` : " /s";
	if (unit === "count" && !suffix) suffix = " count";
	return [1000 ** power, suffix];
}

function formatted(value: number, [divisor, suffix, digits = 3]: DisplayUnit) {
	if (!Number.isFinite(value)) return "—";
	const scaled = value / divisor;
	const magnitude = Math.abs(scaled);

	const text =
		magnitude >= 1e6 || (magnitude > 0 && magnitude < 1e-4)
			? scaled.toExponential(2)
			: String(Number(scaled.toPrecision(digits)));
	return text + suffix;
}

export function measurement(value: number, unit: Unit) {
	return formatted(value, displayUnit(unit, Math.abs(value), false));
}

/** One prefix for the full extent, including negative values, thresholds and zero. */
export function axisLabels(ticks: readonly number[], unit: Unit) {
	const magnitude = Math.max(0, ...ticks.filter(Number.isFinite).map(Math.abs));
	const display = displayUnit(unit, magnitude, true);
	return ticks.map((value) => formatted(value, display));
}

export function scale(lines: Line[], threshold?: number) {
	const low = Math.min(0, threshold ?? 0, ...lines.map((line) => line.min ?? 0));
	const high = Math.max(0, threshold ?? 0, ...lines.map((line) => line.max ?? 0));
	const span = high - low || 1;
	const y = (value: number) => 100 - 100 * ((value - low) / span);
	const ticks = Array.from({ length: 5 }, (_, i) => low + span * ((4 - i) / 4));
	return { ticks, y, low, span };
}
export function ratio(at: number, window: Interval) {
	return (at - window.from) / (window.to - window.from);
}

// Retain only the most recent two projections (usually the full window and its zoom).
// Pixel-rounded path strings never feed back into the cursor, table or evidence.
type Projection = { key: string; d: string };

/** One scratch buffer per mounted board. Encoding coordinates directly avoids constructing
 * several temporary strings per point on each redraw. Only the finished string escapes. */
function pathWriter() {
	const decoder = new TextDecoder();
	let bytes = new Uint8Array(0);
	let length = 0;
	// SVG coordinates are non-negative pixels, rounded to hundredths with no trailing zeros.
	function coordinate(value: number) {
		const scaled = Math.round(value * 100);
		const whole = Math.floor(scaled / 100);
		let place = 1;
		while (place < 1e14 && place * 10 <= whole) place *= 10;
		for (; place >= 1; place /= 10) bytes[length++] = 48 + (Math.floor(whole / place) % 10);
		const fraction = scaled % 100;
		if (fraction) {
			bytes[length++] = 46; // .
			bytes[length++] = 48 + Math.floor(fraction / 10);
			if (fraction % 10) bytes[length++] = 48 + (fraction % 10);
		}
	}
	return {
		begin(count: number) {
			// Command, viewport x, space, y in [0,100], optional zero-length segment.
			const size = count * 32;
			if (bytes.length < size) bytes = new Uint8Array(size);
			length = 0;
		},
		point(x: number, y: number, move: boolean) {
			bytes[length++] = move ? 77 : 76; // M or L
			coordinate(x);
			bytes[length++] = 32;
			coordinate(y);
			if (move) {
				// l0 0: a round cap keeps a single isolated reading visible.
				bytes[length++] = 108;
				bytes[length++] = 48;
				bytes[length++] = 32;
				bytes[length++] = 48;
			}
		},
		finish() {
			return decoder.decode(bytes.subarray(0, length));
		},
	};
}

const pixel = (n: number) => Math.round(n * 100) / 100;
export function path(
	engine: Engine,
	line: Line,
	width: number,
	window: Interval,
	domain: ReturnType<typeof scale>,
	points: boolean,
	writer = pathWriter(),
) {
	const { times, values, projections } = line;
	const key = `${engine.kind}:${window.from}:${window.to}:${domain.low}:${domain.span}:${width}:${points}`;
	const cached = projections.find((item) => item.key === key);
	if (cached) return cached.d;
	const indices = engine.extrema(times, values, window.from, window.to, width);
	let d = "";
	// The sampler handles bucket starts inside the window. At most one preceding
	// bucket overlaps; draw only its visible portion without inventing a new sample.
	const edge = line.start;
	if (edge < line.end && times[edge] < window.from && Number.isFinite(values[edge])) {
		const end = Math.min(window.to, times[edge] + line.series.stepMs);
		const extent = points ? 0 : pixel(width * ratio(end, window));
		d = `M0 ${pixel(domain.y(values[edge]))}l${extent} 0`;
	}
	writer.begin(indices.length);
	let start = true;
	for (let j = 0; j < indices.length; j++) {
		const i = indices[j];
		if (i === -1) {
			start = true;
			continue;
		}
		writer.point(width * ratio(times[i], window), domain.y(values[i]), start || points);
		start = false;
	}
	d += writer.finish();
	if (projections.length === 2) projections.shift();
	projections.push({ key, d });
	return d;
}
