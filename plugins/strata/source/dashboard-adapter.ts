// At the worker boundary only. Return model samples, never the source's text, metadata or diagnostics.
import { createHash } from "node:crypto";
import { epochOf } from "@earendil-works/pi-roam/v1";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { Interval, Series } from "../model.ts";
import { dashboardArgs, dashboardSlots } from "./dashboard-args.ts";
import { boundedJson } from "./dashboard-json.ts";
import {
	dashboardLimits,
	type DashboardFilter,
	type DashboardPanel,
	type DashboardQuery,
	safeText,
} from "./dashboard-recipe.ts";

export { dashboardArgs } from "./dashboard-args.ts";
export const dashboardBytes = 65536;
const { stepMs } = dashboardLimits;
const strict = { onExcessProperty: "error" } as const;
const decodeReply = Schema.decodeUnknownSync(
	Schema.Struct({
		isError: Schema.optionalKey(Schema.Literal(false)),
		_meta: Schema.optionalKey(Schema.JsonObject),
		structuredContent: Schema.optionalKey(Schema.Json),
		content: Schema.Array(Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })).check(
			Schema.isMaxLength(1),
		),
	}),
	strict,
);
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decodeLabel = Schema.decodeUnknownSync(
	Schema.String.check(Schema.isBetweenLength(1, 512), Schema.isPattern(/\S/)),
);
const decodeValue = Schema.decodeUnknownSync(
	Schema.Finite.check(Schema.isBetween({ minimum: -Number.MAX_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER })),
);
const decodeTimestamp = Schema.decodeUnknownSync(
	Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8640000000000000 })),
);

// JSON.parse keeps the last value of a repeated key. Reject that ambiguity by counting
// key tokens before and after parsing. The input is already byte bounded and valid JSON.
function textData(text: string) {
	const data = decodeJson(text);
	const normalized = boundedJson(data, dashboardBytes);
	const keys = (s: string) => Array.from(s.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/g)).filter((m) => m[1]).length;
	if (keys(text) !== keys(normalized)) throw new Error();
	return data;
}

function complete(data: unknown): void {
	if (Array.isArray(data)) data.forEach(complete);
	else if (Predicate.isObject(data))
		for (const [key, child] of Object.entries(data)) {
			const field = key.replaceAll("_", "").toLowerCase();
			if (
				[
					"truncated",
					"istruncated",
					"partial",
					"ispartial",
					"hasmore",
					"error",
					"errors",
					"nextcursor",
					"nextpagetoken",
				].includes(field) &&
				child !== null &&
				child !== false &&
				child !== ""
			)
				throw new Error();
			complete(child);
		}
}

// The recipe admits only bounded simple keys. No language, wildcards or inherited properties.
function at(root: unknown, path: string) {
	let value = root;
	if (path === "") return value;
	for (const key of path.split(".")) {
		if (!Predicate.isObjectOrArray(value) || !Object.hasOwn(value, key)) throw new Error();
		if (Array.isArray(value)) {
			if (!/^(?:0|[1-9][0-9]*)$/.test(key)) throw new Error();
			value = value[Number(key)];
		} else value = value[key];
	}
	return value;
}

function utc(value: unknown) {
	if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.000)?(?:Z|\+00:00)$/.test(value))
		throw new Error();
	const normalized = value.replace(" ", "T").replace(/(?:\.000)?(?:Z|\+00:00)$/, ".000Z");
	const instant = Date.parse(normalized);
	if (!Number.isSafeInteger(instant) || new Date(instant).toISOString() !== normalized) throw new Error();
	return instant;
}

// Use the full validated scope for matching and duplicate detection. Shorten only for display.
// Reserve every untouched label first; even a literal copy of a compact label cannot hide a group.
function displayLabels(labels: Iterable<string>) {
	const used = new Set(labels);
	const compact = new Map<string, string>();
	for (const label of [...used].filter((s) => s.length > 120).sort()) {
		const head = label.slice(0, 48).replace(/\p{Cs}$/u, "");
		const tail = label.slice(-58).replace(/^\p{Cs}/u, "");
		const tag = createHash("sha256").update(label).digest("hex").slice(0, 8);
		let display = `${head}…${tag}…${tail}`;
		// At most 100 original labels and 99 prior compactions, so the suffix still fits.
		for (let n = 1; used.has(display); n++) display = `${head}…${tag}-${n}…${tail}`;
		used.add(display);
		compact.set(label, display);
	}
	return compact;
}

type Samples = Map<string, Map<number, number | null>>;
function projection(panel: DashboardPanel, window: Interval) {
	const slots = dashboardSlots(window);
	const lines: Samples = new Map();
	function line(raw: unknown, distinct: boolean) {
		const label = decodeLabel(raw);
		if (!safeText(label) || label.trim() !== label) throw new Error();
		const existing = lines.get(label);
		if (distinct && existing) throw new Error();
		const points = existing ?? new Map<number, number | null>();
		lines.set(label, points);
		if (lines.size > dashboardLimits.panelSeries || lines.size * slots > dashboardLimits.panelSamples)
			throw new Error();
		return (time: number, point: unknown) => {
			if (
				!Number.isSafeInteger(time) ||
				time < window.from ||
				time >= window.to ||
				time % stepMs !== 0 ||
				points.has(time)
			)
				throw new Error();
			const value = point === null ? null : decodeValue(point);
			if (value !== null && value < 0 && panel.unit !== "scalar" && panel.aggregation !== "difference")
				throw new Error();
			points.set(time, value);
		};
	}
	function finish(): Series[] {
		const compact = displayLabels(lines.keys());
		return Array.from(lines, ([label, points], index) => ({
			id: `${panel.id}.${index}`,
			label: compact.get(label) ?? label,
			unit: panel.unit,
			aggregation: panel.aggregation,
			stepMs,
			offsetMs: 0,
			samples: Array.from({ length: slots }, (_, i) => {
				const time = window.from + i * stepMs;
				return { at: epochOf(time), value: points.get(time) ?? null };
			}),
		}));
	}
	return { line, finish };
}

type Line = ReturnType<typeof projection>["line"];
function rows(data: unknown, q: Extract<DashboardQuery, { kind: "json" }>, title: string, line: Line) {
	complete(data);
	const groups = q.series === undefined ? [data] : at(data, q.series);
	if (!Array.isArray(groups) || groups.length > dashboardLimits.panelSeries) throw new Error();
	for (const group of groups) {
		const entries = at(group, q.rows);
		if (!Array.isArray(entries) || entries.length > dashboardLimits.panelSamples) throw new Error();
		const groupLine =
			q.series === undefined ? undefined : line(q.label === undefined ? title : at(group, q.label), true);
		for (const entry of entries) {
			const add = groupLine ?? line(q.label === undefined ? title : at(entry, q.label), false);
			const stamp = at(entry, q.time);
			const time = q.timestamp === "iso" ? utc(stamp) : decodeTimestamp(stamp) * (q.timestamp === "s" ? 1000 : 1);
			add(time, at(entry, q.value));
		}
	}
}

// A metrics endpoint returns an untrusted explorer link and one tagged JSON array.
// Discard the link. Only the exact expression and its grouped scopes supply data.
const tagged =
	/^<METADATA>\n  <metrics_explorer_url>https:\/\/app\.datadoghq\.com\/[^<>\s\\]+<\/metrics_explorer_url>\n<\/METADATA>\n<JSON_DATA>\n([^\r\n]+)\n<\/JSON_DATA>\n$/;
const decodeMetrics = Schema.decodeUnknownSync(
	Schema.Array(
		Schema.Struct({
			expression: Schema.String,
			scope: Schema.String,
			start_time: Schema.String,
			interval_ms: Schema.Literal(stepMs),
			point_count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
			values: Schema.String,
			// The recipe, not upstream display metadata, fixes the projected unit.
			unit: Schema.optionalKey(Schema.Json),
		}),
	).check(Schema.isMaxLength(dashboardLimits.panelSeries)),
	strict,
);
const rawValue = Schema.decodeUnknownSync(
	Schema.String.check(Schema.isPattern(/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/)),
);
function metrics(text: string, args: Record<string, unknown>, window: Interval, title: string, line: Line) {
	const json = tagged.exec(text)?.[1];
	if (json === undefined) throw new Error();
	const query = (args.queries as string[])[0]!;
	const formula = (args.formulas as string[] | undefined)?.[0];
	const approved = formula === undefined ? [query] : [formula, formula.replace(/\bquery0\b/g, () => query)];
	const grouped = /\bby\s*\{/i.test(query);
	for (const item of decodeMetrics(textData(json))) {
		if (
			!approved.includes(item.expression) ||
			utc(item.start_time) !== window.from ||
			item.point_count > dashboardSlots(window) ||
			grouped === (item.scope === "*")
		)
			throw new Error();
		const values = item.values.split(",");
		if (values.length !== item.point_count) throw new Error();
		const add = line(grouped ? item.scope : title, true);
		values.forEach((value, i) => {
			const parsed = value === "" || value === "null" ? null : Number(rawValue(value));
			if (parsed === 0 && /[1-9]/.test(value.split(/[eE]/)[0]!)) throw new Error();
			add(window.from + i * stepMs, parsed);
		});
	}
}

/** The transport already buffered the result. Limit the entire envelope before projecting approved fields. */
export function dashboardSeries(
	reply: unknown,
	panel: DashboardPanel,
	window: Interval,
	filters: readonly DashboardFilter[],
): Series[] {
	try {
		const args = dashboardArgs(panel, window, filters);
		boundedJson(reply, dashboardBytes);
		const { _meta, structuredContent, content } = decodeReply(reply);
		complete(_meta);
		const text = content[0]?.text;
		const { line, finish } = projection(panel, window);
		if (panel.query.kind === "datadog") {
			if (structuredContent !== undefined || text === undefined) throw new Error();
			metrics(text, args, window, panel.title, line);
		} else {
			const parsed = text === undefined ? undefined : textData(text);
			if (
				structuredContent !== undefined &&
				parsed !== undefined &&
				boundedJson(structuredContent, dashboardBytes) !== boundedJson(parsed, dashboardBytes)
			)
				throw new Error();
			rows(structuredContent === undefined ? parsed : structuredContent, panel.query, panel.title, line);
		}
		return finish();
	} catch {
		throw new Error("Invalid dashboard response.");
	}
}
