// The inspector works only on this capture. Keep calculations in source units; never turn pixels into evidence IDs.
import { epochOf } from "@earendil-works/pi-roam/v1";
import type { Engine } from "./engine.ts";
import { LogTail, TraceIndex } from "./indices.ts";
import type { Capture, Definition, Focus, Frames, Interval, Selection, Span } from "./model.ts";

export function instant(at: number): string {
	return new Date(at).toISOString().slice(0, -1).replace("T", " ");
}

export function clock(at: number): string {
	return instant(at).slice(11);
}

export function period({ from, to }: Interval): string {
	const start = instant(from);
	const end = instant(to);
	return `${start.replace(/(:00)?\.000$/, "")}–${(start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) : end).replace(/(:00)?\.000$/, "")} UTC`;
}

export function duration(ms: number): string {
	return ms >= 1000 && ms % 100 === 0 ? `${ms / 1000} s` : `${ms} ms`;
}

/** Time-only input uses the displayed UTC day. Reject JS Date's normalization of e.g. February 30 and 24:00. */
function parseTime(text: string, date: string): number {
	const match = /^(?:(\d{4}-\d\d-\d\d)[ T])?(\d\d:\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?Z?$/.exec(text.trim());
	if (!match) return NaN;
	const iso = `${match[1] ?? date}T${match[2]}:${match[3] ?? "00"}.${(match[4] ?? "").padEnd(3, "0")}Z`;
	const time = Date.parse(iso);
	return Number.isFinite(time) && new Date(time).toISOString() === iso ? time : NaN;
}

export function typedInterval(start: string, end: string, window: Interval): Interval | undefined {
	const date = instant(window.from).slice(0, 10);
	const from = parseTime(start, date);
	const to = parseTime(end, date);
	return from >= window.from && to <= window.to && from < to ? { from: epochOf(from), to: epochOf(to) } : undefined;
}

export function boundedInterval(a: number, b: number, window: Interval): Interval {
	const from = Math.max(window.from, Math.min(Math.floor(a), window.to - 1));
	const to = Math.min(window.to, Math.max(from + 1, Math.ceil(b)));
	return { from: epochOf(from), to: epochOf(to) };
}

export function spanInterval(span: Span, window: Interval): Interval {
	return boundedInterval(span.start, span.start + span.durationMs, window);
}

export function source(selection: Selection) {
	if (selection.span) return "waterfall";
	if (selection.rows) return "rows";
	return "plot";
}

/** A marker and its discussion must always belong to the same panel, even with repeated panel kinds. */
export function sceneTarget({ panels }: Definition, { panel, selection }: Focus): string {
	return (
		panel ??
		panels.find(
			(item) =>
				item.kind === source(selection) &&
				(item.kind !== "plot" || !item.series || !selection.series || item.series.includes(selection.series)),
		)?.id ??
		panels[0].id
	);
}

export function openRoots(spans: Frames["spans"]): string[] {
	const parents = new Set(spans.map((span) => span.parent));
	return spans.filter((span) => !span.parent && parents.has(span.id)).map((span) => span.id);
}

/** The schema permits a collapsed ancestor of a named span. On a jump, reveal the named row, never a substitute. */
export function expansion(focus: Focus, spans: Frames["spans"]): string[] {
	const ids = new Set(focus.expanded ?? openRoots(spans));
	if (focus.selection.span) {
		const byId = new Map(spans.map((span) => [span.id, span]));
		let parent = byId.get(focus.selection.span)?.parent;
		while (parent) {
			ids.add(parent);
			parent = byId.get(parent)?.parent;
		}
	}
	return [...ids];
}

/** Only compact oversized writes. A restored selection always reveals its ancestors; independent folds still matter. */
export function compactFocus(focus: Focus, spans: Frames["spans"]): Focus {
	if (!focus.expanded || focus.expanded.length <= 100) return focus;
	const { expanded, ...base } = focus;
	const path = new Set(expansion({ selection: focus.selection, expanded: [] }, spans));
	const independent = expanded.filter((id) => !path.has(id));
	const defaults = new Set(openRoots(spans).filter((id) => !path.has(id)));
	if (independent.length === defaults.size && independent.every((id) => defaults.has(id))) return base;
	// [] deliberately closes other roots. Never truncate a list that still exceeds the write limit.
	return { ...base, expanded: independent };
}

/** Build once per capture; repeated panels use the same lookup. No feed state crosses capture boundaries. */
export function indexFrames(frames: Frames) {
	const logs = new LogTail();
	logs.append(frames.logs);
	return { trace: new TraceIndex(frames.spans), logs };
}

type TimeColumns = { starts?: Float64Array; ends?: Float64Array; times?: Float64Array };

/** Only for one immutable capture. Build columns lazily for linked targets, never for the mutable log tail. */
export function captureInspector(capture: Capture) {
	const columns: TimeColumns = {};
	return (engine: Engine, selection: Selection, panelId?: string, sourceId?: string) =>
		collect(engine, capture, columns, selection, panelId, sourceId);
}

/** A one-off call always reads the current rows, even if the caller edited them in place. */
export function highlights(
	engine: Engine,
	capture: Capture,
	selection: Selection,
	panelId?: string,
	sourceId?: string,
) {
	return collect(engine, capture, {}, selection, panelId, sourceId);
}

/** Derive highlights separately from what was actually selected. A correlation never becomes an implicit citation. */
function collect(
	engine: Engine,
	{ frames, definition }: Capture,
	columns: TimeColumns,
	selection: Selection,
	panelId?: string,
	sourceId?: string,
) {
	const { spans, logs } = frames;
	const panels = new Map(definition.panels.map((panel) => [panel.id, panel.kind]));
	// Apply a link only at its own endpoints, in either direction. When a plot selects a trace and
	// that trace selects events, the waterfall at the middle of the two links must be the same one.
	const accepts = (id: string) =>
		(!panelId || panels.get(panelId) !== panels.get(id) || id === panelId) &&
		(!sourceId || panels.get(sourceId) !== panels.get(id) || id === sourceId);
	const links = definition.links.filter(({ from, to }) => accepts(from) && accepts(to));
	const timeTargets = new Set(links.filter((link) => link.by === "interval").map((link) => link.to));
	const toSpans = Array.from(timeTargets).some((id) => panels.get(id) === "waterfall");
	const toLogs = Array.from(timeTargets).some((id) => panels.get(id) === "rows");
	const byTrace = links.some(
		(link) =>
			link.by === "trace" &&
			(!selection.interval || !!selection.span || !!selection.rows || timeTargets.has(link.from)),
	);
	const span = spans.find((entry) => entry.id === selection.span);
	const selected = new Set(selection.rows);
	const rows = logs.filter((row) => selected.has(row.id));
	const samePlot = !sourceId || panels.get(sourceId) !== "plot" || !panelId || panelId === sourceId;
	const intervals = selection.interval && samePlot ? [selection.interval] : [];
	if (span && toSpans) intervals.push(spanInterval(span, definition.scope.window));
	if (toLogs) for (const row of rows) intervals.push(boundedInterval(row.at, row.at + 1, definition.scope.window));
	const spanIds = new Set<string>();
	const rowIds = new Set<string>();
	if (selection.interval) {
		const { from, to } = selection.interval;
		if (toSpans) {
			columns.starts ??= Float64Array.from(spans, (item) => item.start);
			columns.ends ??= Float64Array.from(spans, (item) => item.start + item.durationMs);
			for (const i of engine.intervals(columns.starts, columns.ends, from, to)) spanIds.add(spans[i].id);
		}
		if (toLogs) {
			columns.times ??= Float64Array.from(logs, (row) => row.at);
			const [first, last] = engine.range(columns.times, from, to);
			for (let i = first; i < last; i++) rowIds.add(logs[i].id);
		}
	}
	// A single visible trace provides context before any selection. With multiple traces require an explicit match.
	const traces = new Set<string>();
	if (byTrace) {
		const seen = new Set(spans.map((item) => item.traceId));
		if (span) traces.add(span.traceId);
		else if (rows.length) {
			for (const row of rows) if (row.traceId && seen.has(row.traceId)) traces.add(row.traceId);
		} else for (const item of spans) if (spanIds.has(item.id)) traces.add(item.traceId);
		if (!rows.length && !traces.size && !selection.interval && seen.size === 1) traces.add(spans[0].traceId);
		if (rows.length) {
			for (const item of spans)
				if (
					rows.some(
						(row) =>
							row.traceId === item.traceId && row.at >= item.start && row.at < item.start + item.durationMs,
					)
				)
					spanIds.add(item.id);
		}
	}
	const matches = new Set(logs.filter((row) => row.traceId && traces.has(row.traceId)).map((row) => row.id));
	const { service, window } = definition.scope;
	const related = new Set(
		logs
			.filter((row) => !row.traceId && row.service === service && window.from <= row.at && row.at < window.to)
			.map((row) => row.id),
	);
	return { intervals, spanIds, rowIds, matches, related, grouped: traces.size > 0 };
}
