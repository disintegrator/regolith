// Values that cross the page, worker and server boundary. Time is always absolute UTC milliseconds, [from, to).
import {
	arr,
	bool,
	EpochMs,
	int,
	lit,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	PersonId,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";

/** IDs are never coordinates, array offsets or JavaScript numbers (including external event IDs). */
export const Key = str({ min: 1, max: 96, pattern: "^[a-zA-Z0-9_.:-]+$" });
export const Interval = obj({ from: EpochMs, to: EpochMs });
export type Interval = Static<typeof Interval>;
const title = str({ min: 1, max: 120, pattern: "\\S" });
const step = int({ min: 1, max: 86_400_000 });

// A plot has one vertical unit. Other units need separate panels, not a second, implicit scale.
export const Unit = oneOf("ms", "s", "bytes", "count", "%", "per-second", "scalar");
export type Unit = Static<typeof Unit>;
const magnitude = num({ min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER });
const panel = {
	id: Key,
	title,
	description: opt(str({ max: 400 })),
	group: opt(Key),
	width: opt(oneOf("half", "full")),
	collapsed: opt(bool()),
};
export const Panel = union([
	obj({
		...panel,
		kind: lit("plot"),
		input: lit("series"),
		series: opt(arr(Key, { min: 1, max: 100 })),
		threshold: opt(obj({ unit: Unit, value: magnitude })),
		display: opt(oneOf("line", "points", "value")),
	}),
	obj({ ...panel, kind: lit("waterfall"), input: lit("spans") }),
	obj({ ...panel, kind: lit("rows"), input: lit("logs") }),
]);
export type Panel = Static<typeof Panel>;
export const Link = obj({ from: Key, to: Key, by: oneOf("interval", "trace") });
// Groups share the board's resolved clock and filters. Both lists use dependency-first order.
export const Group = obj({ id: Key, title, layout: oneOf("row", "column", "grid"), parent: opt(Key) });
export type Group = Static<typeof Group>;
export const Transform = obj({
	id: Key,
	label: title,
	operation: oneOf("difference", "sum", "ratio"),
	left: Key,
	right: Key,
});
export type Transform = Static<typeof Transform>;
export const Definition = obj({
	groups: opt(arr(Group, { min: 1, max: 24 })),
	transforms: opt(arr(Transform, { min: 1, max: 16 })),
	scope: obj({ window: Interval, stepMs: step, service: Key, region: Key }),
	panels: arr(Panel, { min: 1, max: 60 }),
	links: arr(Link, { max: 120 }),
	// Absent on a supplied snapshot. No URL, query text, grant, tool name or executable binding.
	binding: opt(
		obj({
			source: lit("synthetic"),
			template: oneOf("checkout.v1", "signals.v1"),
			streams: opt(int({ min: 2, max: 64 })),
		}),
	),
});
export type Definition = Static<typeof Definition>;

const line = {
	id: Key,
	label: title,
	unit: Unit,
	aggregation: oneOf(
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
	stepMs: step,
	/** Add this to each source timestamp to align the series with the viewport. */
	offsetMs: int({ min: 0, max: 86_400_000 }),
};
export const Block = obj({ ...line, start: EpochMs, values: arr(nullable(magnitude), { min: 1, max: 4096 }) });
export type Block = Static<typeof Block>;
export const Series = obj({
	...line,
	samples: arr(obj({ at: EpochMs, value: nullable(magnitude) }), { max: 4_096 }),
});
export type Series = Static<typeof Series>;
export const Span = obj({
	id: Key,
	traceId: Key,
	parent: opt(Key),
	name: title,
	start: EpochMs,
	durationMs: num({ min: 0 }),
	status: oneOf("ok", "error", "unknown"),
});
export type Span = Static<typeof Span>;
export const LogRow = obj({
	id: Key,
	at: EpochMs,
	traceId: opt(Key),
	service: Key,
	severity: oneOf("info", "warn", "error"),
	message: str({ max: 2_048 }),
});
export type LogRow = Static<typeof LogRow>;
export const Frames = obj({
	version: Key,
	coverage: Interval,
	truncated: bool(),
	series: arr(Series, { max: 100 }),
	// Alternative compact layout for regular UTC buckets. Never combine with non-empty series.
	blocks: opt(arr(Block, { min: 1, max: 100 })),
	spans: arr(Span, { max: 2_000 }),
	logs: arr(LogRow, { max: 2_000 }),
	events: arr(obj({ id: Key, at: EpochMs, label: title }), { max: 64 }),
});
export type Frames = Static<typeof Frames>;

/** The exact view of a selection, not its rendering. Its optional zoom and expansion survive a citation. */
export const Selection = obj({
	interval: opt(Interval),
	series: opt(Key),
	span: opt(Key),
	rows: opt(arr(Key, { min: 1, max: 100 })),
});
export type Selection = Static<typeof Selection>;
export const Focus = obj({
	panel: opt(Key),
	selection: Selection,
	zoom: opt(Interval),
	expanded: opt(arr(Key, { max: 100 })),
});
export type Focus = Static<typeof Focus>;
export const Note = str({ min: 1, max: 2_000, pattern: "\\S" });
export const Mark = obj({ focus: Focus, note: opt(Note) });
export type Mark = Static<typeof Mark>;
export const Publication = obj({ definition: Definition, frames: opt(Frames), marks: opt(arr(Mark, { max: 32 })) });
export type Publication = Static<typeof Publication>;

/** The immutable part of a capture. Pinning and discussion never change these bytes. */
export const Capture = obj({
	id: Key,
	revision: int({ min: 1 }),
	createdAt: EpochMs,
	definition: Definition,
	frames: Frames,
});
export type Capture = Static<typeof Capture>;
// A separate append generation survives expiry without keeping receipt keys, evidence or authors.
export const SupplyGeneration = int({ min: 0 });
/** Only small metadata is watched. The evidence and its mutable discussion are separate reads. */
export const Manifest = obj({
	supplyGeneration: SupplyGeneration,
	dashboard: opt(bool()),
	revision: int({ min: 1 }),
	definition: Definition,
	latest: nullable(Key),
	captures: arr(
		obj({
			id: Key,
			createdAt: EpochMs,
			revision: int({ min: 1 }),
			expiresAt: nullable(EpochMs),
			reviewVersion: int({ min: 0 }),
		}),
	),
});
export type Manifest = Static<typeof Manifest>;
export const Author = union([
	obj({ kind: lit("person"), person: PersonId, name: str() }),
	obj({ kind: lit("agent"), session: SessionId }),
	obj({ kind: lit("example") }),
]);
export type Author = Static<typeof Author>;
const authored = { id: Key, author: Author, at: EpochMs };
export const Anchor = obj({ ...authored, focus: Focus, note: opt(Note) });
export type Anchor = Static<typeof Anchor>;
export const Comment = obj({ ...authored, text: Note, citations: arr(Key, { max: 12 }) });
export type Comment = Static<typeof Comment>;
export const Thread = obj({ id: Key, anchor: Key, resolved: bool(), comments: arr(Comment, { min: 1 }) });
export type Thread = Static<typeof Thread>;
/** A person chose this recipient for this comment. Delivery uses the person's own session permissions. */
export const Question = obj({
	...authored,
	thread: Key,
	comment: Key,
	session: SessionId,
	refresh: opt(bool()),
	answer: opt(Key),
});
export type Question = Static<typeof Question>;
export const Review = obj({ anchors: arr(Anchor), threads: arr(Thread), questions: opt(arr(Question, { max: 128 })) });
export type Review = Static<typeof Review>;
