// Shared by publication preview and the server. A plan never reads the source: all costs and possible synthetic
// targets are known from the template. Supplied and bound frames pass the same record checks.
import { checkValue } from "@earendil-works/pi-roam/v1";
import { CHECKOUT_LENGTH, CHECKOUT_STEP, checkoutTargets, signalIds } from "./checkout.ts";
import { Definition, Focus, Frames, type Interval, type Unit, Publication } from "./model.ts";

export const MAX_BYTES = 512 * 1024;
const MAX_DURATION = 31 * 86_400_000;
const MAX_BUCKETS = 4_096;
const MAX_POINTS = 65_536;
const bytes = (value: Publication | Frames | Definition) => new TextEncoder().encode(JSON.stringify(value)).length;
const distinct = (ids: string[]) => new Set(ids).size === ids.length;
const idsOf = (records: { id: string }[]) => records.map(({ id }) => id);
// The UTC editor and the text equivalent both use four-digit calendar years.
const epoch = (at: number) => Number.isSafeInteger(at) && at >= 0 && at < Date.UTC(10_000, 0, 1);
const contains = (window: Interval, at: number) => at >= window.from && at < window.to;
const within = (window: Interval, { from, to }: Interval) => window.from <= from && from < to && to <= window.to;

// Validate the graph without materializing any points. A derived column has the left input's clock,
// including nulls, so its maximum allocation is known before a fixed template is allowed to run.
type Column = { id: string; unit: Unit; count: number };
function validateLayers({ panels, transforms = [] }: Definition, inputs: Column[]) {
	const columns = new Map(inputs.map((column) => [column.id, column]));
	if (inputs.length + transforms.length > 100) return "At most 100 source and derived series fit a board.";
	let samples = inputs.reduce((n, line) => n + line.count, 0);
	for (const { id, operation, left, right } of transforms) {
		const a = columns.get(left),
			b = columns.get(right);
		if (!a || !b) return "Use a source series or earlier result as each transform input.";
		if (columns.has(id)) return "A transform cannot replace an existing series.";
		if (a.unit !== b.unit) return "Transform inputs must have the same unit.";
		samples += a.count;
		columns.set(id, { id, unit: operation === "ratio" ? "scalar" : a.unit, count: a.count });
	}
	if (samples > MAX_POINTS) return "At most 65,536 source and derived metric samples fit a board.";
	for (const panel of panels) {
		if (panel.kind !== "plot") continue;
		const ids = panel.series ?? Array.from(columns.keys());
		if (ids.some((id) => !columns.has(id))) return "Unknown series in plot.";
		const scale = new Set(ids.map((id) => columns.get(id)?.unit));
		if (panel.threshold) scale.add(panel.threshold.unit);
		if (scale.size > 1) return "Cannot overlay incompatible units or thresholds.";
	}
	return undefined;
}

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
	if (bytes(definition) > 12 * 1024) return "Definition exceeds 12 KiB.";
	if (
		binding?.template === "signals.v1" &&
		(to - from < 60_000 || stepMs < CHECKOUT_STEP || from < 3_600_000 || stepMs > to - from)
	)
		return "signals.v1 needs at least one minute, a preceding hour and a step between 10 seconds and the window length.";
	if (
		binding?.template === "checkout.v1" &&
		(stepMs !== CHECKOUT_STEP || to - from !== CHECKOUT_LENGTH || from < 3_600_000)
	)
		return "checkout.v1 needs four minutes at a 10-second step and a preceding hour.";
	if (
		binding?.streams &&
		(binding.template !== "signals.v1" || Math.ceil((to - from) / stepMs) * binding.streams > MAX_POINTS)
	)
		return "Only signals.v1 supports dense columns, up to 65,536 total samples.";
	const groups = new Set<string>();
	for (const group of definition.groups ?? []) {
		if (groups.has(group.id)) return "Group IDs must be unique.";
		if (group.parent && !groups.has(group.parent)) return "Group parents must precede children.";
		groups.add(group.id);
	}
	const derived = new Set(idsOf(definition.transforms ?? []));
	for (const { id, left, right } of definition.transforms ?? []) {
		if (derived.has(left) || derived.has(right) || !derived.delete(id))
			return "Use unique, dependency-ordered transforms without cycles.";
	}
	const kinds = new Map(panels.map((panel) => [panel.id, panel.kind]));
	if (kinds.size !== panels.length) return "Panel IDs must be unique.";
	for (const panel of panels) {
		if (panel.group && !groups.has(panel.group)) return "Unknown panel group.";
		if (panel.kind === "plot" && panel.series && !distinct(panel.series))
			return "Each plot layer needs a distinct series.";
	}
	if (binding) {
		const count = Math.ceil((to - from) / stepMs);
		const problem = validateLayers(
			definition,
			signalIds(binding.streams ?? 2).map((id) => ({ id, unit: "ms", count })),
		);
		if (problem) return problem;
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
		const edge = JSON.stringify([link.from, link.to]);
		if (edges.has(edge)) return "Duplicate link.";
		edges.add(edge);
	}
	return undefined;
}

export function validateFrames(definition: Definition, frames: Frames): string | undefined {
	const shape = checkValue(Frames, frames);
	if (shape !== undefined) return shape;
	if (bytes(frames) > MAX_BYTES) return "Frames exceed the 512 KiB budget.";
	const { coverage, logs, events, spans } = frames;
	if (frames.blocks && frames.series.length) return "Choose dense blocks or series, not both.";
	const series = frames.blocks ?? frames.series;
	if (!within(definition.scope.window, coverage)) return "Coverage must lie within the requested window.";
	for (const records of [series, logs, events, spans]) {
		if (!distinct(idsOf(records))) return "Record IDs must be unique within a signal.";
	}
	const problem = validateLayers(
		definition,
		series.map((line) => ({
			id: line.id,
			unit: line.unit,
			count: "values" in line ? line.values.length : line.samples.length,
		})),
	);
	if (problem) return problem;
	for (const line of series) {
		if (line.stepMs !== definition.scope.stepMs) return "Series resolution differs from the board step.";
		if ("values" in line) {
			const start = line.start + line.offsetMs;
			if (
				!epoch(line.start) ||
				!contains(coverage, start) ||
				!contains(coverage, start + (line.values.length - 1) * line.stepMs)
			)
				return "Column outside coverage after alignment.";
			if (line.unit === "ms" && line.values.some((value) => value !== null && (value < 0 || value > MAX_DURATION)))
				return "Duration is outside the supported millisecond range.";
			continue;
		}
		let next: number | undefined;
		for (const { at, value } of line.samples) {
			const aligned = at + line.offsetMs;
			if (!epoch(at) || !contains(coverage, aligned)) return "Sample outside coverage after alignment.";
			if (next !== undefined && aligned !== next) return "Supply ordered, regular buckets; use null for gaps.";
			if (value !== null && line.unit === "ms" && (value < 0 || value > MAX_DURATION))
				return "Duration is outside the supported millisecond range.";
			next = aligned + line.stepMs;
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

function targetsOf({ blocks, series, spans, logs }: Frames) {
	return { series: idsOf(blocks ?? series), spans: idsOf(spans), logs: idsOf(logs) };
}

function checkTargets(focus: Focus, definition: Definition, targets: ReturnType<typeof targetsOf>): string | undefined {
	const {
		selection: { interval, series, span, rows },
		expanded,
		zoom,
	} = focus;
	const {
		scope: { window },
		panels,
	} = definition;
	if (focus.panel && !panels.some((p) => p.id === focus.panel)) return "Unknown target panel.";
	if (series && !panels.some((p) => p.kind === "plot" && (!p.series || p.series.includes(series))))
		return "Series not displayed on this board.";
	if (span && !panels.some((p) => p.kind === "waterfall")) return "No waterfall on this board.";
	if (rows && !panels.some((p) => p.kind === "rows")) return "No rows panel on this board.";
	if (!interval && !series && !span && !rows) return "Select an interval, series, span or log rows.";
	if ((interval && !within(window, interval)) || (zoom && !within(window, zoom)))
		return "Selection and zoom must be non-empty and within the window.";
	if (series && !targets.series.includes(series) && !definition.transforms?.some((t) => t.id === series))
		return "Series not in this capture.";
	if (span && !targets.spans.includes(span)) return "Span not in this capture.";
	if (rows && (!distinct(rows) || rows.some((id) => !targets.logs.includes(id))))
		return "Choose distinct rows from this capture.";
	if (expanded && (!distinct(expanded) || expanded.some((id) => !targets.spans.includes(id))))
		return "Expand only distinct spans in this capture.";
	return undefined;
}

export function validateFocus(focus: Focus, definition: Definition, frames: Frames): string | undefined {
	return checkValue(Focus, focus) ?? checkTargets(focus, definition, targetsOf(frames));
}

// Reserve the synthetic reply before dispatch. Allow 40 bytes per point (15 digits for time,
// 4 for the value, keys and punctuation), a compact value 5. Include column metadata and the fixed
// trace/log/event envelope (including optional late data and the longest legal service ID).
function replyBudget({ binding, scope: { window, stepMs } }: Definition) {
	if (!binding) return 0;
	const buckets = Math.ceil((window.to - window.from) / stepMs);
	return 4096 + (binding.streams ?? 2) * (256 + buckets * (binding.streams ? 5 : 40));
}

export function validatePublication(publication: Publication): string | undefined {
	const problem = checkValue(Publication, publication) ?? validateDefinition(publication.definition);
	if (problem !== undefined) return problem;
	const { definition, frames, marks } = publication;
	if (!!frames === !!definition.binding) return "Provide either bounded frames or a fixed binding, not both.";
	if (bytes(publication) + replyBudget(definition) > MAX_BYTES)
		return "Publication with its bounded reply exceeds 512 KiB.";
	if (frames) {
		const badFrames = validateFrames(definition, frames);
		if (badFrames !== undefined) return badFrames;
	}
	const targets = frames
		? targetsOf(frames)
		: { ...checkoutTargets, series: signalIds(definition.binding?.streams ?? 2) };
	for (const { focus } of marks ?? []) {
		const reason = checkTargets(focus, definition, targets);
		if (reason !== undefined) return reason;
	}
	return undefined;
}

/** Cost of a validated publication: one fixture read supplies all panels. */
export function preview({ definition, frames }: Publication) {
	return { calls: frames ? 0 : 1, maxBytes: frames ? bytes(frames) : MAX_BYTES, panels: definition.panels.length };
}
