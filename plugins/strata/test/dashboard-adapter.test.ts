// Synthetic time series only. The adapter never opens a source or resolves an endpoint.
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { dashboardArgs, dashboardSeries, dashboardBytes } from "../source/dashboard-adapter.ts";
import { dashboardWindow } from "../source/dashboard-args.ts";
import type { DashboardPanel } from "../source/dashboard-recipe.ts";
import { dashboardFingerprint, validateDashboardArgs } from "../source/dashboard-schema.ts";
import { datadogTool } from "../source/datadog-template.ts";

const window = dashboardWindow(15, 900_001);
const filters = [{ name: "place", label: "Place", value: "fixture:one" }];
const fields = { from: "${from}", to: "${to}", step: "${stepMs}", filter: "unit:${place}" };
const query = {
	kind: "json",
	args: JSON.stringify(fields),
	rows: "data.rows",
	time: "at",
	value: "v",
	label: "name",
	timestamp: "ms",
} as const;
const panel: DashboardPanel = {
	id: "test",
	title: "Example",
	source: "main",
	aggregation: "sum",
	unit: "count",
	display: "line",
	query,
};
const reply = (rows: unknown[]) => ({
	content: [],
	structuredContent: { data: { rows }, unused: "private diagnostic" },
});
const text = (text: string) => ({ content: [{ type: "text", text }] });
const row = { at: 0, v: 0, name: "north" };
const decode = (result: unknown, p = panel) => dashboardSeries(result, p, window, filters);
const refused = { message: "Invalid dashboard response." };

it("expands typed placeholders at absolute completed minutes without rewriting keys", () => {
	assert.deepEqual(window, { from: 0, to: 900000 });
	assert.deepEqual(dashboardArgs(panel, window, filters), {
		from: 0,
		to: 900000,
		step: 60000,
		filter: "unit:fixture:one",
	});
	for (const [kind, from, to] of [
		["Iso", "1970-01-01T00:00:00.000Z", "1970-01-01T00:15:00.000Z"],
		["Seconds", 0, 900],
	] as const) {
		const args = JSON.stringify({ start: "${from" + kind + "}", end: "${to" + kind + "}", list: ["${place}"] });
		assert.deepEqual(dashboardArgs({ ...panel, query: { ...query, args } }, window, filters), {
			start: from,
			end: to,
			list: [filters[0]!.value],
		});
	}
});

it("refuses unbounded windows, undeclared or unsafe variables, credential fields and prototype paths", () => {
	for (const bad of [
		{ ...window, to: epochOf(899999) },
		{ ...window, from: epochOf(-60000) },
		{ from: epochOf(1), to: epochOf(900001) },
	])
		assert.throws(() => dashboardArgs(panel, bad, filters));
	for (const value of ["x} by {y", "*", "${from}", "x\nprivate"])
		assert.throws(() => dashboardArgs(panel, window, [{ ...filters[0]!, value }]));
	for (const bad of [
		{ value: "constructor.name" },
		{ time: "__proto__.x" },
		{ label: "access_token" },
		{ rows: "a[0]" },
		{ label: "x.".repeat(12) + "x" },
		...[
			{ password: "private" },
			{ uri: "private" },
			{ sql: "select" },
			{ filter: "${unknown}" },
			{ from: "now" },
			{ to: "${toIso}" },
		].map((item) => ({ args: JSON.stringify({ ...fields, ...item }) })),
	])
		assert.throws(() => dashboardArgs({ ...panel, query: { ...query, ...bad } }, window, filters), {
			message: "Invalid dashboard request.",
		});
});

it("projects only selected fields, with stable minute slots for unordered rows and separate groups", () => {
	const result = reply([{ ...row, at: 120000, v: 2 }, row, { ...row, name: "south", v: null }]);
	const lines = decode(result);
	assert.equal(lines.length, 2);
	assert.deepEqual(lines[0]!.samples.slice(0, 3), [
		{ at: 0, value: 0 },
		{ at: 60000, value: null },
		{ at: 120000, value: 2 },
	]);
	assert.equal(lines[0]!.samples.length, 15);
	assert.ok(lines[1]!.samples.every((s) => s.value === null));
	assert.doesNotMatch(JSON.stringify(lines), /private|diagnostic/);
	const content = text(JSON.stringify(result.structuredContent));
	assert.deepEqual(decode(content), lines);
	assert.deepEqual(decode({ ...result, ...content }), lines);
	assert.deepEqual(decode(reply([])), []);
});

it("maps nested series and tuple paths with strict ISO or epoch-second timestamps", () => {
	const p = {
		...panel,
		unit: "scalar",
		query: { ...query, series: "", rows: "points", time: "0", value: "1", timestamp: "iso" },
	} as const;
	const data = [{ name: "A", points: [["1970-01-01T00:01:00Z", -2.5]] }];
	assert.equal(decode(text(JSON.stringify(data)), p)[0]!.samples[1]!.value, -2.5);
	assert.equal(
		decode(reply([{ ...row, at: 60, v: 5 }]), { ...panel, query: { ...query, timestamp: "s" } })[0]!.samples[1]!
			.value,
		5,
	);
	for (const stamp of ["1970-01-01T00:01:00", "1970-01-01T00:01:01Z", "1970-01-01T01:01:00+01:00"])
		assert.throws(() => decode(text(JSON.stringify([{ name: "A", points: [[stamp, 1]] }])), p), refused);
	assert.throws(() => decode(text(JSON.stringify([...data, ...data])), p), refused);
});

it("rejects partial, ambiguous, malformed, hostile and out-of-window data without quoting it", () => {
	const result = reply([row]);
	for (const bad of [
		reply([row, row]),
		reply([{}]),
		{ ...result, isError: true },
		{ ...result, _meta: { has_more: true } },
		{ ...result, structuredContent: { ...result.structuredContent, truncated: true } },
		{ ...result, ...text("{}") },
		text('{"data":{"rows":[],"rows":[]}}'),
		text('{"data":{"rows":[]},"__proto__":{}}'),
		...[
			{ at: 900000 },
			{ at: -60000 },
			{ at: 1 },
			{ v: -1 },
			{ v: Infinity },
			{ v: "1" },
			{ name: "https://example.invalid" },
			{ name: "token=private" },
		].map((change) => reply([{ ...row, ...change }])),
	])
		assert.throws(() => decode(bad), refused);
});

it("counts ignored metadata in the whole reply limit and bounds series after gap padding", () => {
	const result = { ...reply([]), _meta: { note: "" } };
	result._meta.note = "a".repeat(dashboardBytes - Buffer.byteLength(JSON.stringify(result)));
	assert.deepEqual(decode(result), []);
	result._meta.note += "a";
	assert.throws(() => decode(result), refused);
	const rows = Array.from({ length: 101 }, (_, i) => ({ ...row, name: `item${i}` }));
	assert.throws(() => decode(reply(rows)), refused);
	const full = dashboardSeries(reply(rows.slice(0, 100)), panel, dashboardWindow(60, 3600000), filters);
	assert.equal(full.length, 100);
	assert.equal(full.flatMap((s) => s.samples).length, 6000);
});

const metric: DashboardPanel = {
	...panel,
	unit: "per-second",
	aggregation: "rate",
	query: {
		kind: "datadog",
		query: "sum:synthetic{place:${place}} by {site}.weighted()",
		formula: "throughput(query0)",
	},
};
const expression = "throughput(sum:synthetic{place:fixture:one} by {site}.weighted())";
const item = {
	expression,
	scope: "site:a",
	start_time: "1970-01-01T00:00:00Z",
	values: "0,1.25,null",
	interval_ms: 60000,
	point_count: 3,
};
const tagged = (rows: unknown[]) =>
	text(
		`<METADATA>\n  <metrics_explorer_url>https://app.datadoghq.com/synthetic</metrics_explorer_url>\n</METADATA>\n<JSON_DATA>\n${JSON.stringify(rows)}\n</JSON_DATA>\n`,
	);

it("requests one reviewed raw timeseries formula, maps multiple groups and leaves a missing tail null", () => {
	const args = dashboardArgs(metric, window, filters);
	assert.deepEqual(args.queries, ["sum:synthetic{place:fixture:one} by {site}.weighted()"]);
	assert.deepEqual(args.formulas, ["throughput(query0)"]);
	assert.equal(args.raw_data, true);
	assert.equal(args.interval, 60000);
	assert.equal(args.from, "1970-01-01T00:00:00.000Z");
	const result = decode(tagged([item, { ...item, scope: "site:b", values: "1.5e-2", point_count: 1 }]), metric);
	assert.deepEqual(
		result.map((row) => row.label),
		["site:a", "site:b"],
	);
	assert.deepEqual(
		result[0]!.samples.slice(0, 4).map((s) => s.value),
		[0, 1.25, null, null],
	);
	assert.equal(result[1]!.samples[0]!.value, 0.015);
	assert.equal(result[1]!.samples[14]!.value, null);
	assert.deepEqual(decode(tagged([]), metric), []);
});

it("preserves a thirty-minute grid through empty cells and absent tails, discarding upstream units", () => {
	const range = dashboardWindow(30, 1800000);
	const rows = [28, 29, 30].map((point_count, i) => ({
		...item,
		point_count,
		scope: `site:${i}`,
		values: Array.from({ length: point_count }, (_, j) =>
			j === 0 || j === 4 || j === point_count - 1 ? "" : j === 2 ? "0" : "1.75",
		).join(","),
		unit: [null, "private", { description: "private", nested: [true, 12] }][i],
	}));
	const lines = dashboardSeries(tagged(rows), metric, range, filters);
	assert.equal(lines.length, 3);
	assert.doesNotMatch(JSON.stringify(lines), /private/);
	for (const [i, line] of lines.entries()) {
		assert.equal(line.unit, metric.unit);
		assert.deepEqual(
			line.samples,
			Array.from({ length: 30 }, (_, j) => ({
				at: j * 60000,
				value: j === 0 || j === 4 || j >= 27 + i ? null : j === 2 ? 0 : 1.75,
			})),
		);
	}
	const empty = decode(tagged([{ ...item, values: ",," }]), metric);
	assert.ok(empty[0]!.samples.every((p) => p.value === null));
	assert.throws(() => decode(tagged([{ ...item, unit: "x".repeat(dashboardBytes) }]), metric), refused);
});

it("keeps distinct full scopes despite shared ends and a literal compact label collision", () => {
	const head = "site:" + "a".repeat(42) + "🌿";
	const tail = "🌿" + "z".repeat(57);
	const scopes = [
		"s".repeat(120),
		"t".repeat(121),
		head + "1".repeat(48) + tail,
		head + "2".repeat(48) + tail,
		"u".repeat(512),
	];
	const labels = (names: string[]) =>
		decode(tagged(names.map((scope) => ({ ...item, scope }))), metric).map((s) => s.label);
	const result = labels(scopes);
	assert.equal(result[0], scopes[0]);
	assert.ok(result.every((label) => label.length <= 120 && label.isWellFormed()));
	assert.ok(result[2]!.startsWith("site:a") && result[2]!.endsWith("zzz"));
	assert.equal(new Set(result).size, scopes.length);
	assert.deepEqual(labels([...scopes].reverse()).reverse(), result);
	const collision = labels([...scopes, result[2]!]);
	assert.equal(new Set(collision).size, scopes.length + 1);
	assert.equal(collision.at(-1), result[2]);
	assert.throws(() => labels([...scopes, scopes[2]!]), refused);
	assert.throws(() => labels(["s".repeat(513)]), refused);
	assert.throws(() => labels([head + "token=private" + tail]), refused);
});

it("keeps the per-panel metric series bound independent of the dashboard total", () => {
	const groups = Array.from({ length: 101 }, (_, i) => ({ ...item, scope: `site:${i}` }));
	assert.equal(decode(tagged(groups.slice(0, 100)), metric).length, 100);
	assert.throws(() => decode(tagged(groups), metric), refused);
});

it("keeps a single ungrouped query exact; never swaps formula results for raw samples", () => {
	const raw = { ...metric, query: { kind: "datadog", query: "sum:synthetic{*}" } } as const;
	assert.equal(decode(tagged([{ ...item, expression: raw.query.query, scope: "*" }]), raw)[0]!.label, raw.title);
	for (const bad of [
		{ expression: "sum:synthetic{place:fixture:one} by {site}.weighted()" },
		{ scope: "*" },
		{ point_count: 1 },
		{ values: "1.4,0, " },
		{ values: "1.4,0,," },
		{ values: "0,1,1e9999" },
		{ start_time: "1970-01-01T00:01:00Z" },
		{ interval_ms: 1000 },
		{ partial: true },
	])
		assert.throws(() => decode(tagged([{ ...item, ...bad }]), metric), refused);
	assert.throws(() => decode(tagged([item, item]), metric), refused);
});

const str = { type: "string" };
const integer = { type: "integer" };
const schema = {
	type: "object",
	properties: { from: integer, to: integer, filter: str, step: integer },
	additionalProperties: true,
	required: ["from", "to"],
};
it("fingerprints the complete listing and validates only typed declared fields", () => {
	const args = dashboardArgs(panel, window, filters);
	validateDashboardArgs(schema, args);
	const hash = dashboardFingerprint(schema);
	assert.equal(hash, dashboardFingerprint(Object.fromEntries(Object.entries(schema).reverse())));
	assert.notEqual(hash, dashboardFingerprint(schema, { type: "object" }));
	for (const bad of [{ ...args, extra: "private" }, { ...args, to: "now" }, {}])
		assert.throws(() => validateDashboardArgs(schema, bad), { message: "Incompatible dashboard arguments." });
	for (const field of [
		{ ...str, pattern: "private" },
		{ ...str, items: { pattern: "private" } },
		{ $ref: "private" },
		{ oneOf: [str], properties: { extra: str } },
	])
		assert.throws(() => dashboardFingerprint({ ...schema, properties: { field } }));
	assert.throws(() => dashboardFingerprint(schema, { description: "x".repeat(65536) }));
});

it("supports string metric queries alongside unused structured schemas, checking formula capability separately", () => {
	const properties = {
		queries: {
			type: "array",
			items: { anyOf: [str, { type: "object", properties: { unused: { $ref: "private" } } }] },
		},
		from: str,
		to: str,
		interval: integer,
		max_tokens: integer,
		response_format: str,
		raw_data: { type: "boolean" },
		telemetry: { type: "object", properties: { intent: str }, required: ["intent"] },
		optional: { $ref: "private" },
	};
	const source = { type: "object", required: ["queries", "telemetry"], properties };
	const args = dashboardArgs(metric, window, filters);
	assert.match(dashboardFingerprint(source, undefined, datadogTool), /^[a-f0-9]{64}$/);
	assert.throws(() => validateDashboardArgs(source, args, datadogTool));
	validateDashboardArgs(
		{ ...source, properties: { ...properties, formulas: { type: "array", items: str } } },
		args,
		datadogTool,
	);
});
