import type { Engine } from "./engine-core.ts";
import type { Interval, Series, Unit } from "./model.ts";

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
		buffers: new WeakMap<Series, Buffers>(),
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

export function channels(streams: readonly Series[], ids?: readonly string[]) {
	if (!ids) return streams;
	const byId = new Map(streams.map((line) => [line.id, line]));
	return ids.flatMap((id) => byId.get(id) ?? []);
}

/** Capture series are immutable. Reuse their two numeric buffers across panels and zooms,
 * never across a fresh series with the same id. Dropping a capture releases its buffers. */
type Buffers = { times: Float64Array; values: Float64Array; projections: Projection[] };
function buffersFor(series: Series, buffers: WeakMap<Series, Buffers>) {
	const existing = buffers.get(series);
	if (existing) return existing;
	const { samples, offsetMs } = series;
	const times = new Float64Array(samples.length);
	const values = new Float64Array(samples.length);
	for (let i = 0; i < samples.length; i++) {
		times[i] = samples[i].at + offsetMs;
		values[i] = samples[i].value ?? NaN;
	}
	const result: Buffers = { times, values, projections: [] };
	buffers.set(series, result);
	return result;
}

export function columns(series: Series, engine: Engine, { from, to }: Interval, buffers: WeakMap<Series, Buffers>) {
	const { times, values, projections } = buffersFor(series, buffers);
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
		latest: end > start ? series.samples[end - 1] : undefined,
	};
}
export type Line = ReturnType<typeof columns>;

/** Buckets are regular, including explicit null gaps. Lookups never copy columns into a kernel on hover. */
export function sampleAt(line: Line, at: number) {
	const index = (at - line.times[0]) / line.series.stepMs;
	return Number.isInteger(index) && index >= line.start && index < line.end ? line.series.samples[index] : undefined;
}

export function measurement(value: number, unit: Unit) {
	if (unit === "scalar") return String(value);
	if (unit === "%") return `${value}%`;
	return `${value} ${unit === "per-second" ? "/s" : unit}`;
}

export function scale(lines: Line[], threshold?: number) {
	const low = Math.min(0, threshold ?? 0, ...lines.map((line) => line.min ?? 0));
	const high = Math.max(0, threshold ?? 0, ...lines.map((line) => line.max ?? 0));
	const span = high - low || 1;
	const y = (value: number) => 100 - 100 * ((value - low) / span);
	const ticks = Array.from({ length: 5 }, (_, i) => Number((low + span * ((4 - i) / 4)).toPrecision(4)));
	return { ticks, y, low, span };
}
export function ratio(at: number, window: Interval) {
	return (at - window.from) / (window.to - window.from);
}

// Retain only the most recent two projections (usually the full window and its zoom).
// Pixel-rounded path strings never feed back into the cursor, table or evidence.
type Projection = { key: string; d: string };

const pixel = (n: number) => Math.round(n * 100) / 100;
export function path(
	engine: Engine,
	line: Line,
	width: number,
	window: Interval,
	domain: ReturnType<typeof scale>,
	points: boolean,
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
	let start = true;
	for (const i of indices) {
		if (i === -1) {
			start = true;
			continue;
		}
		const point = `${pixel(width * ratio(times[i], window))} ${pixel(domain.y(values[i]))}`;
		// A zero-length segment with a round cap keeps a single isolated reading visible.
		d += start || points ? `M${point}l0 0` : `L${point}`;
		start = false;
	}
	if (projections.length === 2) projections.shift();
	projections.push({ key, d });
	return d;
}
