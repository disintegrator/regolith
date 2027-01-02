// Fixed inputs and synthetic text only. No tool, credential, target or clock lookup.
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { datadogFingerprint } from "../source/datadog-schema.ts";
import { datadogQuery, datadogRequest, datadogTool, parseDatadogResponse, validDatabase } from "../source/datadog.ts";

const database = "test.project:db_a-1";
const window = { from: epochOf(0), to: epochOf(900000) };
const request = datadogRequest(database, window, window.to);

it("prepares only one absolute, fixed count query and never moves it forward", () => {
	assert.equal(datadogTool, "get_datadog_metric");
	assert.deepEqual(request, {
		queries: [
			"sum:gcp.cloudsql.database.postgresql.new_connection_count{database_id:test.project:db_a-1}.as_count()",
		],
		from: "1970-01-01T00:00:00.000Z",
		to: "1970-01-01T00:15:00.000Z",
		interval: 60000,
		raw_data: true,
		response_format: "timeseries",
		max_tokens: 2000,
		telemetry: { intent: "Review new database connection counts over a completed time window." },
	});
	assert.deepEqual(datadogRequest(database, window, 1_765_500_000_000), request);
	assert.ok(Object.isFrozen(request) && Object.isFrozen(request.queries) && Object.isFrozen(request.telemetry));
});

it("accepts only a single literal tag with exactly two ID components", () => {
	for (const id of [
		"",
		"db",
		"a:",
		":b",
		"a::b",
		"a:b:c",
		"a:b*",
		"a:b?",
		"a:b,env:x",
		"a:b} by {host",
		"a:b/other",
		"a:b\n",
		"a:b OR c",
		"a:b%7D",
		"a:β",
		"a:" + "b".repeat(95),
	]) {
		assert.equal(validDatabase(id), false);
		assert.throws(() => datadogQuery(id), { message: "Invalid database ID." });
		assert.throws(() => datadogRequest(id, window, window.to), { message: "Invalid database ID." });
	}
});

it("refuses partial, misaligned, extra, widened or future windows", () => {
	for (const input of [
		{ ...window, to: epochOf(840000) },
		{ ...window, to: epochOf(960000) },
		{ from: epochOf(1), to: epochOf(900001) },
		{ ...window, query: "*" },
	])
		assert.throws(() => datadogRequest(database, input, 1000000), { message: "Invalid metric window." });
	for (const now of [899999, NaN, Infinity])
		assert.throws(() => datadogRequest(database, window, now), { message: "Invalid metric window." });
});

const text = { type: "string" };
const properties = {
	queries: { type: "array", items: { anyOf: [text, { type: "object" }] } },
	from: text,
	to: text,
	interval: { type: "number" },
	raw_data: { type: "boolean" },
	response_format: { type: "string", enum: ["scalar", "timeseries"] },
	max_tokens: { type: "integer", maximum: 20000 },
	telemetry: { type: "object", properties: { intent: text }, required: ["intent"] },
	formulas: { type: "array", items: text },
};
const input = { type: "object", required: ["queries", "telemetry"], properties };

it("compares the entire bounded schema including optional and output fields, ignoring object order only", () => {
	const first = datadogFingerprint(input);
	assert.match(first, /^[a-f0-9]{64}$/);
	assert.equal(
		datadogFingerprint({
			properties: Object.fromEntries(Object.entries(properties).reverse()),
			type: "object",
			required: input.required,
		}),
		first,
	);
	assert.notEqual(datadogFingerprint({ ...input, required: [...input.required].reverse() }), first);
	assert.notEqual(datadogFingerprint({ ...input, properties: { ...properties, formulas: text } }), first);
	assert.notEqual(datadogFingerprint(input, { type: "object" }), first);
});

it("rejects incompatible argument types, extra required fields, unsupported constraints and unbounded schemas", () => {
	for (const patch of [
		{ queries: { type: "array", items: { type: "object" } } },
		{ telemetry: { ...properties.telemetry, required: ["intent", "secret"] } },
		{ raw_data: { type: "boolean", const: false } },
		{ response_format: { type: "string", enum: ["scalar"] } },
		{ interval: { type: "integer", maximum: 59_999 } },
		{ from: { type: "string", pattern: ".*" } },
		{ to: undefined },
	])
		assert.throws(() => datadogFingerprint({ ...input, properties: { ...properties, ...patch } }), {
			message: "Incompatible metric schema.",
		});
	for (const required of [["queries"], ["queries", "telemetry", "formulas"]])
		assert.throws(() => datadogFingerprint({ ...input, required }));
	const cycle: unknown[] = [];
	cycle.push(cycle);
	for (const output of [cycle, "a".repeat(65536), Array.from({ length: 4096 }, () => null)])
		assert.throws(() => datadogFingerprint(input, output), { message: "Incompatible metric schema." });
});

const counts = Array.from({ length: 15 }, (_, i) => (i === 1 ? null : i === 14 ? Number.MAX_SAFE_INTEGER : i));
const series = {
	expression: request.queries[0],
	values: counts.map(String).join(","),
	start_time: request.from,
	interval_ms: 60000,
	point_count: 15,
	scope: "*",
};
function reply(rows: unknown[] = [series]) {
	return {
		content: [
			{
				type: "text",
				text: `<METADATA>\n  <metrics_explorer_url>https://app.datadoghq.com/synthetic/path?test=1</metrics_explorer_url>\n</METADATA>\n<JSON_DATA>\n${JSON.stringify(rows)}\n</JSON_DATA>\n`,
			},
		],
	};
}

it("preserves literal zeros and explicit gaps in a single complete synthetic series", () => {
	assert.deepEqual(parseDatadogResponse(reply(), window, database), counts);
	assert.deepEqual(parseDatadogResponse({ ...reply(), isError: false }, window, database), counts);
});

it("keeps the approved start and marks only missing trailing minutes unavailable", () => {
	for (const point_count of [1, 10, 15]) {
		const prefix = Array.from({ length: point_count }, (_, i) => i);
		const item = reply([{ ...series, point_count, values: prefix.join(",") }]);
		assert.deepEqual(parseDatadogResponse(item, window, database), [
			...prefix,
			...Array.from({ length: 15 - point_count }, () => null),
		]);
	}
	const gap = reply([{ ...series, point_count: 10, values: counts.slice(0, 10).map(String).join(",") }]);
	assert.deepEqual(parseDatadogResponse({ ...gap, _meta: {} }, window, database), [
		...counts.slice(0, 10),
		null,
		null,
		null,
		null,
		null,
	]);
});

it("leaves an all-null prefix for the server to report as no data", () => {
	const item = reply([{ ...series, point_count: 2, values: "null,null" }]);
	assert.deepEqual(
		parseDatadogResponse(item, window, database),
		Array.from({ length: 15 }, () => null),
	);
});

it("refuses empty, shifted, clipped, truncated and inconsistent prefixes", () => {
	const prefix = { ...series, point_count: 10, values: counts.slice(0, 10).map(String).join(",") };
	for (const change of [
		{ point_count: 0, values: "" },
		{ point_count: 16, values: `${series.values},0` },
		{ point_count: 9 },
		{ point_count: 11 },
		{ point_count: 10.5 },
		{ point_count: "10" },
		{ point_count: 1, values: "" },
		{ values: prefix.values.slice(0, -1) },
		{ start_time: "1970-01-01T00:01:00.000Z" },
		{ start_time: "1970-01-01T00:05:00.000Z" },
		{ interval_ms: 90000 },
		{ truncated: true },
		{ extra: true },
	])
		assert.throws(() => parseDatadogResponse(reply([{ ...prefix, ...change }]), window, database), {
			message: "Invalid metric reply.",
		});
});

it("rejects malformed, truncated, extra, oversize or misbound results without quoting their contents", () => {
	const bad = [
		...["", " 1", "-1", "0.1", "1e2", "9007199254740992", "private"].map((value) =>
			[value, ...counts.slice(1).map(String)].join(","),
		),
		series.values + ",0",
		series.values.slice(2),
	];
	const { content } = reply();
	for (const item of [
		reply([]),
		reply([series, series]),
		{ content: [{ type: "text", text: content[0]!.text.replace("[{", '[{"expression":"*",') }] },
		{ content: [...content, ...content] },
		{ content, isError: true },
		{ content, structuredContent: {} },
		{ content: [{ type: "text", text: "private" }] },
		{ content: [{ type: "text", text: "é".repeat(33000) }] },
		...bad.map((values) => reply([{ ...series, values }])),
		...[
			{ expression: datadogQuery("other:fixture") },
			{ expression: series.expression.replace(database, "*") },
			{ scope: `database_id:${database}` },
			{ scope: "" },
			{ start_time: request.to },
			{ start_time: "1970-01-01T00:00:00" },
			{ start_time: "1970-01-01T01:00:00+01:00" },
			{ start_time: "1970-01-01T00:00:00.001Z" },
			{ start_time: "1970-01-01 00:00:00Z" },
			{ interval_ms: 30000, point_count: 30 },
			{ interval_ms: "60000" },
			{ point_count: 14 },
			{ truncated: true },
		].map((change) => reply([{ ...series, ...change }])),
	]) {
		assert.throws(() => parseDatadogResponse(item, window, database), { message: "Invalid metric reply." });
	}
});

it("accepts only exact UTC spellings of the approved start minute", () => {
	for (const tail of ["Z", ".000Z", "+00:00", ".000+00:00"]) {
		const start_time = `1970-01-01T00:00:00${tail}`;
		assert.deepEqual(parseDatadogResponse(reply([{ ...series, start_time }]), window, database), counts);
	}
});

it("discards the explorer link and rejects extra tags, malformed metadata and truncation", () => {
	const original = reply().content[0]!.text;
	for (const text of [
		original.replace("https://", "http://"),
		original.replace(".com/", ".com.invalid/"),
		original.replace("/synthetic/", "/unexpected\n/"),
		original.replace("</METADATA>", "<other/>\n</METADATA>"),
		original.replace("</JSON_DATA>", ""),
		`${original}private`,
		original + original,
	])
		assert.throws(() => parseDatadogResponse({ content: [{ type: "text", text }] }, window, database), {
			message: "Invalid metric reply.",
		});
});

it("checks the byte cap on the wrapper including metadata, not just the data row", () => {
	const full = reply();
	const padding = 65536 - Buffer.byteLength(JSON.stringify(full));
	const item = full.content[0]!;
	item.text = item.text.replace("path", "path" + "x".repeat(padding));
	assert.deepEqual(parseDatadogResponse(full, window, database), counts);
	item.text = item.text.replace("path", "pathx");
	assert.throws(() => parseDatadogResponse(full, window, database), { message: "Invalid metric reply." });
});

it("discards standard top-level MCP metadata without changing series validation", () => {
	const _meta = { "fixture.invalid/trace": { private: "not returned", tags: [true, false, null, 1] } };
	assert.deepEqual(parseDatadogResponse({ ...reply(), _meta }, window, database), counts);
	assert.deepEqual(parseDatadogResponse({ ...reply(), _meta: {} }, window, database), counts);
	const block = reply().content[0]!;
	for (const invalid of [
		{ ...reply(), _meta, isError: true },
		{ ...reply(), _meta, extra: {} },
		{ content: [{ ...block, _meta }] },
		{ ...reply([{ ...series, scope: "other" }]), _meta },
	])
		assert.throws(() => parseDatadogResponse(invalid, window, database), { message: "Invalid metric reply." });
});

it("rejects non-object, non-JSON, cyclic and deeply nested MCP metadata", () => {
	const cycle: unknown[] = [];
	cycle.push(cycle);
	let deep: unknown = null;
	for (let i = 0; i < 20; i++) deep = { nested: [deep] };
	for (const _meta of [null, [], 42, "private", { invalid: NaN }, { undefined }, { cycle }, { deep }])
		assert.throws(() => parseDatadogResponse({ ...reply(), _meta }, window, database), {
			message: "Invalid metric reply.",
		});
});

it("includes discarded MCP metadata in the full UTF-8 byte budget", () => {
	const result = { ...reply(), _meta: { note: "" } };
	const remaining = 65536 - Buffer.byteLength(JSON.stringify(result));
	result._meta.note = "é".repeat(Math.floor(remaining / 2)) + "x".repeat(remaining % 2);
	assert.deepEqual(parseDatadogResponse(result, window, database), counts);
	result._meta.note += "x";
	assert.throws(() => parseDatadogResponse(result, window, database), { message: "Invalid metric reply." });
});
