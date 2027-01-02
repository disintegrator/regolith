// Pure request preparation. There is no tool discovery, dispatch or credential handling here.
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { Interval } from "../model.ts";
import { datadogOptions, datadogQuery, mcpLimits } from "./datadog-template.ts";
export { datadogQuery, datadogTool, validDatabase } from "./datadog-template.ts";

const minuteMs = datadogOptions.interval;
const timestamp = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8_640_000_000_000_000 }));
const minute = timestamp.check(Schema.isMultipleOf(minuteMs));
const decodeWindow = Schema.decodeUnknownOption(Schema.Struct({ from: minute, to: minute }), {
	onExcessProperty: "error",
});

function checked(window: Interval) {
	const time = decodeWindow(window);
	if (Option.isNone(time)) throw new Error("Invalid metric window.");
	const { from, to } = time.value;
	if (to - from !== mcpLimits.buckets * minuteMs) throw new Error("Invalid metric window.");
	return time.value;
}
const iso = (time: number) => DateTime.formatIso(DateTime.makeUnsafe(time));

/** The clock only checks completeness; it never shifts the approved UTC bounds. */
export function datadogRequest(database: string, window: Interval, now: number) {
	const { from, to } = checked(window);
	if (!Schema.is(timestamp)(now) || to > now) throw new Error("Invalid metric window.");
	return Object.freeze({
		queries: Object.freeze([datadogQuery(database)] as const),
		from: iso(from),
		to: iso(to),
		...datadogOptions,
	} as const);
}

export type DatadogRequest = ReturnType<typeof datadogRequest>;

// Direct MCP calls keep protocol metadata that code mode strips. Bound recursion and the
// minimum encoded size before serializing the whole reply for the exact UTF-8 budget.
const metadata = Schema.Json.check(
	Schema.makeFilter((value) => {
		let remaining: number = mcpLimits.bytes;
		function fits(item: Schema.Json, depth: number): boolean {
			if (depth > 12 || --remaining < 0) return false;
			if (typeof item === "string") return (remaining -= item.length) >= 0;
			if (item === null || typeof item !== "object") return true;
			if (Array.isArray(item)) return item.every((child) => fits(child, depth + 1));
			for (const [key, child] of Object.entries(item)) {
				remaining -= key.length;
				if (!fits(child, depth + 1)) return false;
			}
			return true;
		}
		return Predicate.isObject(value) && fits(value, 0);
	}),
);

const decodeReply = Schema.decodeUnknownSync(
	Schema.Struct({
		isError: Schema.optionalKey(Schema.Literal(false)),
		_meta: Schema.optionalKey(metadata),
		content: Schema.Tuple([
			Schema.Struct({
				type: Schema.Literal("text"),
				text: Schema.String.check(Schema.isMaxLength(mcpLimits.bytes)),
			}),
		]),
	}),
	{ onExcessProperty: "error" },
);
const decodeCount = Schema.decodeUnknownSync(Schema.String.check(Schema.isPattern(/^(?:0|[1-9][0-9]{0,15})$/)));

// The ungrouped result's scope is "*". The expression must still name the exact approved database.
const series = Schema.Struct({
	expression: Schema.String,
	values: Schema.String,
	start_time: Schema.String,
	interval_ms: Schema.Literal(minuteMs),
	point_count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: mcpLimits.buckets })),
	scope: Schema.Literal("*"),
});
const decodeSeries = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Tuple([series])), {
	onExcessProperty: "error",
});
// Match and discard one metadata line. Never resolve, open or forward the explorer URL.
const envelope =
	/^<METADATA>\n  <metrics_explorer_url>https:\/\/app\.datadoghq\.com\/[^<>\s\\]+<\/metrics_explorer_url>\n<\/METADATA>\n<JSON_DATA>\n([^\n\r]+)\n<\/JSON_DATA>\n$/;

/** Pi has already buffered the result. Bound the entire wrapper, never retain metadata or diagnostics. */
export function parseDatadogResponse(reply: unknown, window: Interval, database: string): (number | null)[] {
	const { from, to } = checked(window);
	try {
		const decoded = decodeReply(reply);
		if (new TextEncoder().encode(JSON.stringify(decoded)).length > mcpLimits.bytes) throw new Error();
		const json = envelope.exec(decoded.content[0].text)?.[1];
		if (!json) throw new Error();
		const [row] = decodeSeries(json);
		// The reviewed compact encoding also prevents duplicate fields silently winning.
		if (JSON.stringify([row]) !== json) throw new Error();
		// Compare to the approved instant, accepting only UTC spellings, not Date.parse's loose grammar.
		const start = row.start_time.replace(/(?:\.000)?(?:Z|\+00:00)$/, ".000Z");
		if (
			row.expression !== datadogQuery(database) ||
			start !== iso(from) ||
			from + row.interval_ms * row.point_count > to
		)
			throw new Error();
		const values = row.values.split(",");
		if (values.length !== row.point_count) throw new Error();
		const counts = values.map((value) => {
			if (value === "null") return null;
			const count = Number(decodeCount(value));
			if (!Number.isSafeInteger(count)) throw new Error();
			return count;
		});
		// Recent minutes may not be available yet. Never shift the prefix or infer zeros.
		while (counts.length < mcpLimits.buckets) counts.push(null);
		return counts;
	} catch {
		throw new Error("Invalid metric reply.");
	}
}
