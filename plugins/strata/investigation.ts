// A shorthand for an ordinary supplied snapshot. There is no source, query or live binding.
import {
	arr,
	bool,
	checkValue,
	EpochMs,
	epochOf,
	int,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import * as Schema from "effect/Schema";
import { type Frames, Key, LogRow, type Mark, Note, type Panel, type Publication, Span, Unit } from "./model.ts";
import { validatePublication } from "./planner.ts";
import { safeText } from "./source/dashboard-recipe.ts";

const line = obj({
	id: Key,
	label: str({ min: 1, max: 120, pattern: "\\S" }),
	unit: Unit,
	aggregation: opt(
		oneOf(
			"p50",
			"p75",
			"p90",
			"p95",
			"p99",
			"avg",
			"min",
			"max",
			"sum",
			"count",
			"last",
			"rate",
			"difference",
			"ratio",
		),
	),
	values: arr(nullable(num({ min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER })), { min: 1, max: 4096 }),
});
const annotation = union([
	obj({ at: EpochMs, to: opt(EpochMs), series: opt(Key), text: Note }),
	obj({ span: Key, text: Note }),
	obj({ row: Key, text: Note }),
]);
export const Investigation = obj({
	name: str({ min: 1, max: 200, pattern: "\\S" }),
	from: EpochMs,
	to: EpochMs,
	stepMs: opt(int({ min: 1, max: 86400000 })),
	service: opt(Key),
	region: opt(Key),
	truncated: opt(bool()),
	series: opt(arr(line, { max: 16 })),
	logs: opt(arr(LogRow, { max: 2000 })),
	spans: opt(arr(Span, { max: 2000 })),
	notes: opt(arr(annotation, { max: 32 })),
	approved: opt(bool()),
});
export type Investigation = Static<typeof Investigation>;

// A guardrail, not a substitute for redaction or permission to share every field.
function redacted(value: unknown): boolean {
	if (typeof value === "string")
		return (
			safeText(value.replace(/[\r\n\t]/g, " ")) &&
			!/\b(?:authorization|password|passwd|secret|token|(?:api|access|private)[_-]?key|cookie)["']?\s*[:=]/i.test(
				value,
			)
		);
	return value === null || typeof value !== "object" || Object.values(value).every(redacted);
}

export class InvalidInvestigation extends Schema.TaggedError<InvalidInvestigation, { readonly brand: unique symbol }>()(
	"InvalidInvestigation",
	{
		message: Schema.String,
	},
) {}
const invalid = (message: string) => new InvalidInvestigation({ message });

export function investigation(input: Investigation): Publication {
	if (checkValue(Investigation, input) !== undefined) throw invalid("Check the snapshot fields and limits.");
	if (!redacted(input)) throw invalid("Remove credentials, URLs and control characters before sharing.");
	const {
		from,
		to,
		service = "unspecified",
		region = "unspecified",
		truncated = false,
		series = [],
		logs = [],
		spans = [],
		notes = [],
	} = input;
	if (to <= from) throw invalid("Use a non-empty UTC window [from,to).");
	if (!series.length && !logs.length && !spans.length) throw invalid("Supply at least one series, log row or span.");
	if (series.length && !input.stepMs) throw invalid("Supply stepMs for regular series.");
	const stepMs = input.stepMs ?? Math.ceil((to - from) / 4096);
	const panels: Panel[] = [];
	const links: Publication["definition"]["links"] = [];
	const blocks = series.map(({ id, label, values, unit, aggregation = "last" }) => {
		if (id === "logs" || id === "spans") throw invalid("Use series IDs other than logs and spans.");
		if (values.length !== Math.ceil((to - from) / stepMs))
			throw invalid("Supply one value per bucket from the start, using null for gaps.");
		panels.push({
			kind: "plot",
			input: "series",
			id,
			title: label,
			series: [id],
			...(values.length === 1 ? { display: "points" as const } : {}),
		});
		if (spans.length) links.push({ from: id, to: "spans", by: "interval" });
		if (logs.length) links.push({ from: id, to: "logs", by: "interval" });
		return { id, label, unit, aggregation, values, start: from, stepMs, offsetMs: 0 };
	});
	if (spans.length) panels.push({ kind: "waterfall", input: "spans", id: "spans", title: "Spans" });
	if (logs.length) panels.push({ kind: "rows", input: "logs", id: "logs", title: "Logs" });
	if (spans.length && logs.length) links.push({ from: "spans", to: "logs", by: "trace" });
	const events: Frames["events"] = [];
	const marks = notes.map((note, index): Mark => {
		if ("row" in note) return { note: note.text, focus: { panel: "logs", selection: { rows: [note.row] } } };
		if ("span" in note) return { note: note.text, focus: { panel: "spans", selection: { span: note.span } } };
		// Keep annotation order for the review. Event flags must instead be chronological.
		const label = note.text.trim().replace(/\s+/g, " ");
		events.push({
			at: note.at,
			id: `note-${index + 1}`,
			label: label.length <= 120 ? label : label.slice(0, 119).replace(/[\ud800-\udbff]$/, "") + "…",
		});
		const interval = { from: note.at, to: note.to ?? epochOf(Math.min(to, note.at + stepMs)) };
		return {
			note: note.text,
			focus: note.series
				? { panel: note.series, selection: { series: note.series, interval } }
				: { selection: { interval } },
		};
	});
	events.sort((a, b) => a.at - b.at);
	const publication: Publication = {
		definition: { scope: { window: { from, to }, stepMs, service, region }, panels, links },
		frames: {
			version: "investigation.v1",
			coverage: { from, to },
			truncated,
			series: [],
			...(blocks.length ? { blocks } : {}),
			logs,
			spans,
			events,
		},
		marks,
	};
	const problem = validatePublication(publication);
	if (problem) throw invalid(problem);
	return publication;
}
