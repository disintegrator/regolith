import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, checkValue, defineFacet } from "@earendil-works/pi-roam/v1";
import { ids, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { BoardKind, DashboardPlan, DashboardPanels } from "../contract.ts";
import { strataPlugin } from "../plugin.ts";
import {
	dashboardLimits,
	type DashboardBinding,
	type DashboardRecipe,
	type DashboardPanel,
	validBinding,
	validPanel,
	validRecipe,
} from "../source/dashboard-recipe.ts";
import { projected } from "../source/dashboard-server.ts";
import { DashboardStore, serveDashboardStore } from "../source/dashboard-store.ts";
import { datadogTool } from "../source/datadog-template.ts";

const clock = { from: "${from}", to: "${to}", interval: "${stepMs}" };
const json = {
	kind: "json",
	args: JSON.stringify({ ...clock, dimensions: { site: "${site}", name: "Synthetic traffic" } }, null, 2),
	rows: "data.points",
	time: "0",
	value: "1",
	timestamp: "ms",
} as const;
const first: DashboardPanel = {
	id: "traffic",
	source: "left",
	title: "Traffic",
	display: "points",
	unit: "count",
	aggregation: "sum",
	query: json,
};
const metric = { kind: "datadog", query: "avg:synthetic{site:${site}}", formula: "per_minute(query0) * 2" } as const;
const second: DashboardPanel = { ...first, id: "other", source: "right", query: metric };
const filters = [{ name: "site", label: "Site", value: "test" }];
const recipe: DashboardRecipe = {
	version: 1,
	title: "Demo",
	minutes: 30,
	refresh: 0,
	panels: [first, second],
	filters,
};
const binding: DashboardBinding = {
	recipe,
	session: ids.session("session"),
	bindings: [
		{ alias: "left", source: "server", tool: "read_counts", fingerprint: "first" },
		{ alias: "right", source: "server", tool: datadogTool, fingerprint: "second" },
	],
};

it("keeps portable aliases separate from private registrations, including two tools on one server", () => {
	assert.ok(validRecipe(recipe));
	assert.ok(validBinding(binding));
	assert.ok(validBinding({ ...binding, bindings: binding.bindings.toReversed() }));
	assert.ok(!validRecipe({ ...recipe, bindings: binding.bindings }));
	const [left, right] = binding.bindings;
	for (const bindings of [
		[left],
		[left, left],
		[left, right, { ...left, alias: "extra" }],
		[right, { ...left, tool: datadogTool }],
		[left, { ...right, tool: "read_counts" }],
		[right, { ...left, tool: "write_counts" }],
	])
		assert.ok(!validBinding({ ...binding, bindings }));
	for (const extra of [{ results: [] }, { grant: true }, { token: "no" }, { session: "" }])
		assert.ok(!validBinding({ ...binding, ...extra }));
});
it("carries all sixteen panels and aliases through registration, approval and results", () => {
	assert.equal(dashboardLimits.panels, 16);
	const panels = Array.from({ length: dashboardLimits.panels }, (_, i) => ({
		...first,
		id: `p${i}`,
		source: `alias${i}`,
	}));
	const bindings = panels.map(({ source: alias }) => ({ ...binding.bindings[0]!, alias }));
	const saved = { ...binding, recipe: { ...recipe, panels }, bindings };
	assert.ok(validBinding(saved));
	const plan = {
		...saved,
		id: "plan",
		board: "board",
		base: 1,
		home: "home",
		bindings: bindings.map((b) => ({ ...b, name: "test", generation: "generation" })),
		expiresAt: 60000,
		timeoutMs: 30000,
	};
	assert.equal(checkValue(DashboardPlan, plan), undefined);
	assert.notEqual(checkValue(DashboardPlan, { ...plan, bindings: [...plan.bindings, plan.bindings[0]] }), undefined);
	const result = panels.map(({ id }) => ({ id, series: [] }));
	assert.equal(checkValue(DashboardPanels, result), undefined);
	assert.notEqual(checkValue(DashboardPanels, [...result, result[0]]), undefined);
});
it("bounds grouped panels independently and counts gaps toward the aggregate sample budget", () => {
	function accepts(minutes: 30 | 60, groups: number[]) {
		const panels = groups.map((_, i) => ({ ...first, id: `p${i}` }));
		const plan: DashboardPlan = {
			id: "plan",
			session: binding.session,
			board: ids.thing("board", BoardKind),
			base: 1,
			home: "home",
			recipe: { ...recipe, minutes, panels },
			bindings: [{ ...binding.bindings[0]!, name: "test", generation: "generation" }],
			expiresAt: ids.epochMs(7_200_000),
			timeoutMs: 30000,
		};
		const stepMs = dashboardLimits.stepMs;
		const window = { from: ids.epochMs(0), to: ids.epochMs(minutes * stepMs) };
		const samples = Array.from({ length: minutes }, (_, i) => ({
			at: ids.epochMs(i * stepMs),
			value: i === 0 ? 1 : null,
		}));
		const result = panels.map(({ id, unit, aggregation }, i) => ({
			id,
			series: Array.from({ length: groups[i]! }, (_, j) => ({
				id: `${id}.${j}`,
				label: `Group ${j}`,
				unit,
				aggregation,
				stepMs,
				offsetMs: 0,
				samples,
			})),
		}));
		return checkValue(DashboardPanels, result) === undefined && projected(plan, window, result);
	}
	assert.ok(accepts(60, [40, 40, 40, 40, 40, 40, 40]));
	assert.ok(accepts(60, [100]));
	assert.ok(!accepts(60, [101]));
	assert.ok(accepts(30, [100, 100, 100, 100, 100, 12]));
	assert.ok(!accepts(30, [100, 100, 100, 100, 100, 13]));
	// 409 complete hour-long series occupy 24,540 slots; one more exceeds 24,576.
	assert.ok(accepts(60, [100, 100, 100, 100, 9]));
	assert.ok(!accepts(60, [100, 100, 100, 100, 10]));
});
it("enforces ordered panel bounds, literal filters, safe paths and formula subset", () => {
	for (const extra of [
		{ minutes: 45 },
		{ refresh: 1 },
		{ panels: [first, first] },
		{ panels: [first, { ...second, source: first.source }] },
		{ panels: [] },
		{ panels: Array.from({ length: dashboardLimits.panels + 1 }, (_, i) => ({ ...first, id: `p${i}` })) },
		{ filters: [] },
		{ filters: [...filters, ...filters] },
		{ filters: [{ ...filters[0], value: "*" }] },
		{ filters: [...filters, { ...filters[0], name: "from" }] },
	])
		assert.ok(!validRecipe({ ...recipe, ...extra }));
	for (const source of ["__proto__", "constructor", "toString", "a.b"])
		assert.ok(!validPanel({ ...first, source }, filters));
	for (const rows of ["__proto__.value", "a.constructor", "a..b", "a[0]", "a.".repeat(12) + "b", "credentials"])
		assert.ok(!validPanel({ ...first, query: { ...json, rows } }, filters));
	for (const formula of ["query1", "query0 + query1", "eval(query0)", "query0;", "query0 * ${site}"])
		assert.ok(!validPanel({ ...second, query: { ...metric, formula } }, filters));
});
it("requires matched, typed clock fields and unambiguous JSON without credentials or script arguments", () => {
	const accepts = (args: string) =>
		validPanel({ ...first, query: { ...json, args } }, [{ name: "site", label: "Site", value: "ken" }]);
	assert.ok(accepts(JSON.stringify({ start_time_iso: "${fromIso}", end_time_iso: "${toIso}" })));
	assert.ok(accepts(JSON.stringify({ start: "${fromSeconds}", end: "${toSeconds}" })));
	for (const value of [
		{ from: "${from}" },
		{ ...clock, to: "${toIso}" },
		{ from_seconds: "${from}", to_seconds: "${to}" },
		{ ...clock, from: "before ${from}" },
		{ ...clock, start: 0 },
		{ time: clock },
		{ ...clock, x: "${other}" },
		{ ...clock, headers: {} },
		{ ...clock, foo: { api_key: "hidden" } },
		{ ...clock, query: "query" },
		{ ...clock, metric: "SELECT something" },
		{ ...clock, metric: "https://example.invalid" },
		{ ...clock, other: "${stepMs}" },
		{ ...clock, metric: "to${site}:value" },
	])
		assert.ok(!accepts(JSON.stringify(value)));
	assert.ok(!accepts('{"from":0,"from":"${from}","to":"${to}"}'));
	assert.ok(!accepts('{"__proto__":{},"from":"${from}","to":"${to}"}'));
});

it("reloads only the explicitly saved row per person and board, and removes rows on owner cleanup", async (t) => {
	const root = fileURLToPath(new URL("../", import.meta.url));
	const k = await kindServer(
		{ name: strataPlugin.name, root, server: defineFacet(serveDashboardStore) },
		BoardKind,
		context,
	);
	t.after(() => k.close());
	const one = { board: ids.thing("one", BoardKind), person: ids.person("ann") };
	const two = { ...one, person: ids.person("ben") };
	const other = { ...one, board: ids.thing("two", BoardKind) };
	await k.host.root(async (ctx) => {
		const store = await ctx.get(DashboardStore, {});
		assert.equal(await store.load(one, ctx), null);
		await store.save({ ...one, binding }, ctx);
		await assert.rejects(store.save({ ...one, binding: { ...binding, bindings: binding.bindings.slice(1) } }, ctx));
		assert.equal(await store.load(two, ctx), null);
		assert.equal(await store.load(other, ctx), null);
		await store.save({ ...two, binding: { ...binding, session: ids.session("other") } }, ctx);
		await store.save({ ...other, binding }, ctx);
	}, context);
	await k.reload();
	await k.host.root(async (ctx) => {
		const store = await ctx.get(DashboardStore, {});
		assert.deepEqual(await store.load(one, ctx), binding);
		await store.remove(one, ctx);
		assert.equal(await store.load(one, ctx), null);
		assert.deepEqual(await store.load(other, ctx), binding);
		await store.forgetSession({ session: binding.session }, ctx);
		assert.equal(await store.load(other, ctx), null);
		assert.ok(await store.load(two, ctx));
		await store.forgetPersons({ persons: [two.person] }, ctx);
		assert.equal(await store.load(two, ctx), null);
		await store.save({ ...one, binding }, ctx);
		await store.clear({ board: one.board }, ctx);
		assert.equal(await store.load(one, ctx), null);
	}, context);
});
