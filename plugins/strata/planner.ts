// Shared by publication preview and the server. A plan never reads the source: all costs and possible synthetic
// targets are known from the template. Supplied and bound frames pass the same record checks.
import { checkValue } from "@earendil-works/pi-roam/v1";
import { CHECKOUT_LENGTH, CHECKOUT_STEP, checkoutTargets } from "./checkout.ts";
import { Definition, Focus, Frames, type Interval, Publication } from "./model.ts";

export const MAX_BYTES = 512 * 1024;
const MAX_DURATION = 31 * 86_400_000;
const MAX_BUCKETS = 4_096;
const bytes = (value: Publication | Frames) => new TextEncoder().encode(JSON.stringify(value)).length;
const distinct = (ids: string[]) => new Set(ids).size === ids.length;
const idsOf = (records: { id: string }[]) => records.map(({ id }) => id);
// The UTC editor and the text equivalent both use four-digit calendar years.
const epoch = (at: number) => Number.isSafeInteger(at) && at >= 0 && at < Date.UTC(10_000, 0, 1);
const contains = (window: Interval, at: number) => at >= window.from && at < window.to;
const within = (window: Interval, { from, to }: Interval) => window.from <= from && from < to && to <= window.to;

export function validateDefinition(definition: Definition): string | undefined {
	const shape = checkValue(Definition, definition);
	if (shape !== undefined) return shape;
	const {
		scope: {
			window: { from, to },
			stepMs,
		},
		binding,
		panels,
		links,
	} = definition;
	if (!epoch(from) || !epoch(to) || from >= to) return "Expected a non-empty UTC window.";
	if (to - from > MAX_DURATION || to - from > MAX_BUCKETS * stepMs)
		return "Narrow the window to at most 31 days and 4096 buckets.";
	if (binding && (stepMs !== CHECKOUT_STEP || to - from !== CHECKOUT_LENGTH || from < 3_600_000))
		return "checkout.v1 needs four minutes at a 10-second step and a preceding hour.";
	const kinds = new Map(panels.map((panel) => [panel.id, panel.kind]));
	if (kinds.size !== panels.length) return "Panel IDs must be unique.";
	if (panels.length !== 3 || new Set(kinds.values()).size !== 3)
		return "Use one plot, one waterfall and one rows panel.";
	for (const panel of panels) {
		if (panel.kind === "plot" && panel.thresholdMs !== undefined && panel.thresholdMs > MAX_DURATION)
			return "Threshold is outside the supported millisecond range.";
	}
	// Only forward edges in plot → waterfall → rows (and plot → rows) are legal. This also rules out cycles.
	const edges = new Set<string>();
	for (const link of links) {
		const source = kinds.get(link.from);
		const target = kinds.get(link.to);
		const valid =
			link.by === "interval"
				? source === "plot" && (target === "waterfall" || target === "rows")
				: source === "waterfall" && target === "rows";
		if (!valid) return "An interval links the plot to the waterfall or logs; a trace links the waterfall to logs.";
		const edge = `${source}:${target}`;
		if (edges.has(edge)) return "Duplicate link.";
		edges.add(edge);
	}
	return undefined;
}

export function validateFrames(definition: Definition, frames: Frames): string | undefined {
	const shape = checkValue(Frames, frames);
	if (shape !== undefined) return shape;
	if (bytes(frames) > MAX_BYTES) return "Frames exceed the 512 KiB budget.";
	const { coverage, latency, logs, events, spans } = frames;
	if (!within(definition.scope.window, coverage)) return "Coverage must lie within the requested window.";
	for (const records of [latency, logs, events, spans]) {
		if (!distinct(idsOf(records))) return "Record IDs must be unique within a signal.";
	}
	for (const series of latency) {
		if (series.stepMs !== definition.scope.stepMs) return "Series resolution differs from the board step.";
		let next: number | undefined;
		for (const { at, value } of series.samples) {
			const aligned = at + series.offsetMs;
			if (!epoch(at) || !contains(coverage, aligned)) return "Sample outside coverage after alignment.";
			if (next !== undefined && aligned !== next) return "Supply ordered, regular buckets; use null for gaps.";
			if (value !== null && value > MAX_DURATION) return "Latency is outside the supported millisecond range.";
			next = aligned + series.stepMs;
		}
	}
	for (const rows of [logs, events]) {
		let last = coverage.from;
		for (const { at } of rows) {
			if (at < last || at >= coverage.to) return "Rows and events must be ordered and inside coverage.";
			last = at;
		}
	}
	// Parent before child makes the tree acyclic without recursion, even on a very deep trace.
	const traces = new Map<string, string>();
	let lastStart = 0;
	for (const { id, traceId, parent, start, durationMs } of spans) {
		const end = start + durationMs;
		if (
			start < lastStart ||
			durationMs > MAX_DURATION ||
			!epoch(Math.ceil(end)) ||
			start >= coverage.to ||
			(start < coverage.from && end <= coverage.from)
		)
			return "Spans must be ordered and overlap coverage.";
		if (parent !== undefined && traces.get(parent) !== traceId) return "A span needs an earlier parent in its trace.";
		traces.set(id, traceId);
		lastStart = start;
	}
	return undefined;
}

function targetsOf({ latency, spans, logs }: Frames) {
	return { latency: idsOf(latency), spans: idsOf(spans), logs: idsOf(logs) };
}

function checkTargets(focus: Focus, window: Interval, targets: ReturnType<typeof targetsOf>): string | undefined {
	const {
		selection: { interval, series, span, rows },
		expanded,
		zoom,
	} = focus;
	if (!interval && !series && !span && !rows) return "Select an interval, series, span or log rows.";
	if ((interval && !within(window, interval)) || (zoom && !within(window, zoom)))
		return "Selection and zoom must be non-empty and within the window.";
	if (series && !targets.latency.includes(series)) return "Series not in this capture.";
	if (span && !targets.spans.includes(span)) return "Span not in this capture.";
	if (rows && (!distinct(rows) || rows.some((id) => !targets.logs.includes(id))))
		return "Choose distinct rows from this capture.";
	if (expanded && (!distinct(expanded) || expanded.some((id) => !targets.spans.includes(id))))
		return "Expand only distinct spans in this capture.";
	return undefined;
}

export function validateFocus(focus: Focus, definition: Definition, frames: Frames): string | undefined {
	return checkValue(Focus, focus) ?? checkTargets(focus, definition.scope.window, targetsOf(frames));
}

export function validatePublication(publication: Publication): string | undefined {
	const problem = checkValue(Publication, publication) ?? validateDefinition(publication.definition);
	if (problem !== undefined) return problem;
	const { definition, frames, marks } = publication;
	if (!!frames === !!definition.binding) return "Provide either bounded frames or a fixed binding, not both.";
	if (bytes(publication) > MAX_BYTES) return "Publication exceeds 512 KiB.";
	if (frames) {
		const badFrames = validateFrames(definition, frames);
		if (badFrames !== undefined) return badFrames;
	}
	const targets = frames ? targetsOf(frames) : checkoutTargets;
	for (const { focus } of marks ?? []) {
		const reason = checkTargets(focus, definition.scope.window, targets);
		if (reason !== undefined) return reason;
	}
	return undefined;
}

/** Cost of a validated publication: the one fixture read supplies all three panels. */
export function preview({ definition, frames }: Publication) {
	return { calls: frames ? 0 : 1, maxBytes: frames ? bytes(frames) : MAX_BYTES, panels: definition.panels.length };
}
