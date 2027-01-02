// Synthetic definitions only. Exercise the same argument expansion used by the approval preview.
import assert from "node:assert/strict";
import { it } from "node:test";
import { dashboardArgs, dashboardWindow } from "../source/dashboard-args.ts";
import { safeFormula } from "../source/dashboard-formula.ts";
import { dashboardImportLimit, exportDashboard, importDashboard } from "../source/dashboard-import.ts";
import {
	dashboardLimits,
	type DashboardPresentation,
	type DashboardRecipe,
	validRecipe,
} from "../source/dashboard-recipe.ts";

const query = "avg:fixture.signal{$zone} by {rack}.weighted()";
const metric = { name: "sample", data_source: "metrics", query };
const template = { name: "zone", prefix: "area", default: "first" };
function widget(request: unknown, title = "Synthetic") {
	return { definition: { type: "timeseries", title, requests: [request] } };
}
function pasted(widgets: unknown[], variables: unknown[] = [template]) {
	return JSON.stringify({ title: "Example", template_variables: variables, widgets });
}
const single = widget({ queries: [metric] });
const mixed: DashboardRecipe = {
	version: 1,
	title: "Synthetic mix",
	minutes: 30,
	refresh: 60,
	filters: [],
	panels: [
		{
			id: "a",
			source: "one",
			title: "Panel A",
			display: "points",
			unit: "scalar",
			aggregation: "avg",
			query: { kind: "datadog", query: "avg:fixture.signal{*}" },
		},
		{
			id: "b",
			source: "two",
			title: "Panel B",
			display: "value",
			unit: "count",
			aggregation: "sum",
			query: {
				kind: "json",
				args: JSON.stringify({ start: "${from}", end: "${to}" }),
				rows: "items",
				time: "t",
				value: "n",
				timestamp: "ms",
			},
		},
	],
};
it("round-trips the exact portable recipe including mixed logical aliases, never bindings", () => {
	const output = exportDashboard(mixed);
	assert.deepEqual(JSON.parse(output), mixed);
	assert.deepEqual(importDashboard(output), { recipe: mixed, warnings: [] });
	const bound = { ...mixed, bindings: [{ source: "private" }] };
	assert.throws(() => exportDashboard(bound));
	for (const input of [
		bound,
		{ ...mixed, version: 2 },
		{ ...mixed, session: "private" },
		{ ...mixed, panels: [{ ...mixed.panels[0], tool: "private" }] },
	])
		assert.throws(() => importDashboard(JSON.stringify(input)));
});

it("keeps group and widget order, rewrites only declared selector variables and the single named formula input", () => {
	const first = widget({ queries: [metric], formulas: [{ formula: "throughput(sample)" }] }, "First");
	const second = widget({ q: "sum:fixture.events{area:$zone.value}" }, "Second");
	const group = { definition: { type: "group", title: "Group", widgets: [first, second] } };
	const { recipe } = importDashboard(pasted([group, single]));
	assert.deepEqual(
		recipe.panels.map((p) => [p.title, p.group, p.source]),
		[
			["First", "Group", "main"],
			["Second", "Group", "main"],
			["Synthetic", undefined, "main"],
		],
	);
	assert.equal(recipe.refresh, 0);
	assert.deepEqual(recipe.filters, [{ name: "zone", value: "first", label: "zone" }]);
	const window = dashboardWindow(recipe.minutes, 900000);
	const args = dashboardArgs(recipe.panels[0]!, window, recipe.filters);
	assert.deepEqual(args.queries, ["avg:fixture.signal{area:first} by {rack}.weighted()"]);
	assert.deepEqual(args.formulas, ["throughput(query0)"]);
	assert.deepEqual(dashboardArgs(recipe.panels[1]!, window, recipe.filters).queries, [
		"sum:fixture.events{area:first}",
	]);
	assert.deepEqual(importDashboard(exportDashboard(recipe)).recipe, recipe);
});

it("selects the first formula's own metric, warning on unrepresented queries, formulas, requests, events or widgets", () => {
	for (const formula of ["per_minute(sample)", "(sample * 3) / 2", "sample"]) {
		const { recipe, warnings } = importDashboard(
			pasted([
				widget({
					queries: [{ ...metric, name: "other", query: "max:fixture.other{*}" }, metric],
					formulas: [{ formula }, { formula: "other" }],
				}),
				{ definition: { type: "note" } },
			]),
		);
		assert.deepEqual(recipe.panels[0]?.query, {
			kind: "datadog",
			query: "avg:fixture.signal{area:${zone}} by {rack}.weighted()",
			...(formula === "sample" ? {} : { formula: formula.replace("sample", "query0") }),
		});
		assert.match(warnings.join(" "), /omitted/);
		assert.match(warnings.join(" "), /skipped/);
	}
	for (const extra of [
		{ requests: [...single.definition.requests, { q: "private" }] },
		{ markers: [{}] },
		{ events: [{}] },
	]) {
		const { warnings } = importDashboard(pasted([{ definition: { ...single.definition, ...extra } }]));
		assert.match(warnings.join(" "), /omitted/);
		assert.doesNotMatch(warnings.join(" "), /private/);
	}
	for (const formula of ["sample + other", "unknown(sample)", "sample **", "missing", "sample()"]) {
		const { recipe, warnings } = importDashboard(
			pasted([single, widget({ queries: [metric], formulas: [{ formula }] })]),
		);
		assert.equal(recipe.panels.length, 1);
		assert.match(warnings.join(" "), /skipped/);
	}
});

it("never sends a wildcard, missing default or multiple defaults as a literal or silently drops a filter", () => {
	for (const fields of [{ default: "*" }, { default: undefined }, { defaults: ["one", "two"] }]) {
		const { recipe, warnings } = importDashboard(pasted([single], [{ ...template, ...fields }]));
		assert.equal(recipe.filters[0]?.value, "");
		assert.match(warnings.join(" "), /empty filter/);
		assert.equal(validRecipe(recipe), false);
		assert.throws(() => exportDashboard(recipe));
	}
	for (const vars of [
		[],
		[template, template],
		[{ ...template, default: "first,*" }],
		[{ ...template, prefix: "name,*" }],
	])
		assert.throws(() => importDashboard(pasted([single], vars)));
	for (const q of ["$zone", "avg:fixture.signal{$zone*}", "avg:fixture.signal{${zone}}", "avg:fixture.signal{$other}"])
		assert.throws(() => importDashboard(pasted([widget({ q })])));
});

it("rejects malformed, excessive, credential-bearing or unsupported input without echoing it", () => {
	const dashboard = { title: "private", widgets: [single], template_variables: [template] };
	for (const input of [
		"private",
		" ".repeat(dashboardImportLimit + 1),
		pasted([single]).replace('{"title"', '{"ti\\u0074le":"private","title"'),
		pasted([]),
		pasted(Array.from({ length: dashboardLimits.panels + 1 }, () => single)),
		JSON.stringify({ ...dashboard, extra: JSON.parse("[".repeat(40) + "0" + "]".repeat(40)) }),
		JSON.stringify({ ...dashboard, ignored: { api_key: "private" } }),
		JSON.stringify({ ...dashboard, title: "Bearer private" }),
		JSON.stringify({
			...mixed,
			panels: [
				{
					...mixed.panels[1],
					query: {
						...mixed.panels[1]!.query,
						args: JSON.stringify({ start: "${from}", end: "${to}", authorization: "private" }),
					},
				},
			],
		}),
	]) {
		assert.throws(
			() => importDashboard(input),
			(error: unknown) => error instanceof Error && !error.message.includes("private"),
		);
	}
	assert.throws(() => importDashboard("{", "de"), /prüfen/);
});

it("restricts portable formulas to bounded expressions on query0, not other names or function calls", () => {
	for (const valid of ["query0", "per_second(query0)", "per_hour(query0) * 2.5", "throughput(query0) / (query0 + 1)"])
		assert.ok(safeFormula(valid));
	for (const invalid of [
		"",
		"1",
		"query1",
		"query0 query0",
		"query0 /",
		"query0 + query1",
		"query0()",
		"unknown(query0)",
		"(".repeat(17) + "query0" + ")".repeat(17),
		"query0" + " + 2".repeat(150),
	])
		assert.equal(safeFormula(invalid), false);
});

it("round-trips custom views and logical hints without accepting hidden connections or dangling references", () => {
	const presentation = {
		views: [
			{ id: "first", title: "First", inputs: ["a"], unit: "scalar", operation: "overlay", display: "line" },
			{ id: "second", title: "Second", inputs: ["b"], unit: "count", operation: "overlay", display: "value" },
		],
		sourceHints: [{ alias: "two", server: "Metrics", tool: "read_counts" }],
	} satisfies DashboardPresentation;
	const text = exportDashboard(mixed, "en", presentation);
	assert.deepEqual(JSON.parse(text), { ...mixed, presentation });
	assert.deepEqual(importDashboard(text), { recipe: mixed, presentation, warnings: [] });
	for (const invalid of [
		{ ...presentation, views: presentation.views.slice(1) },
		{ ...presentation, grant: true },
		{ ...presentation, sourceHints: [{ ...presentation.sourceHints[0]!, source: "private-id" }] },
		{ ...presentation, sourceHints: [{ ...presentation.sourceHints[0]!, alias: "unknown" }] },
	]) {
		assert.throws(() => importDashboard(JSON.stringify({ ...mixed, presentation: invalid })));
		assert.throws(() => exportDashboard(mixed, "en", invalid));
	}
	assert.throws(() => importDashboard(JSON.stringify({ title: "Dashboard", widgets: [single], presentation })));
});
