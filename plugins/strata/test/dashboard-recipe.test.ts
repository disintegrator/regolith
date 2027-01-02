import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, checkValue, defineFacet } from "@earendil-works/pi-roam/v1";
import { ids, kindServer } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { BoardKind, DashboardPlan, DashboardPanels } from "../contract.ts";
import { strataPlugin } from "../plugin.ts";
import {
	dashboardLimits,
	type DashboardPresentation,
	validPresentation,
	validViews,
	type DashboardBinding,
	type DashboardRecipe,
	type DashboardPanel,
	validBinding,
	validPanel,
	validRecipe,
} from "../source/dashboard-recipe.ts";
import { projected } from "../source/dashboard-server.ts";
import { DashboardStore, proposalTtl, serveDashboardStore } from "../source/dashboard-store.ts";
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
		{ name: strataPlugin.name, root, server: defineFacet((host) => serveDashboardStore(host)) },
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

it("retains only one addressed draft through reload, consumes it exactly once and expires it at seven days", async (t) => {
	let now = 1_000_000;
	const root = fileURLToPath(new URL("../", import.meta.url));
	const k = await kindServer(
		{
			name: strataPlugin.name,
			root,
			server: defineFacet((host) =>
				serveDashboardStore(
					host,
					Effect.sync(() => now),
				),
			),
		},
		BoardKind,
		context,
	);
	t.after(() => k.close());
	const key = { board: ids.thing("draft", BoardKind), person: ids.person("recipient") };
	const other = { ...key, person: ids.person("other") };
	const another = { ...key, board: ids.thing("another", BoardKind) };
	const offer = {
		board: key.board,
		id: "draft",
		home: "home",
		base: 2,
		session: binding.session,
		recipe,
		expiresAt: ids.epochMs(now + proposalTtl),
	};
	const registration = { ...key, id: offer.id, home: offer.home, base: offer.base, binding };
	assert.equal(proposalTtl, 7 * 24 * 60 * 60 * 1000);
	await k.host.root(async (ctx) => {
		const store = await ctx.get(DashboardStore, {});
		await store.propose({ ...key, offer }, ctx);
		assert.equal(await store.proposal(other, ctx), null);
		assert.equal(await store.proposal(another, ctx), null);
		await store.propose({ ...key, offer: { ...offer, id: "another", session: ids.session("other") } }, ctx);
		assert.deepEqual(await store.proposal(key, ctx), offer);
		await store.propose({ ...key, offer: { ...offer, id: "new" } }, ctx);
		await store.dismiss({ ...key, id: offer.id }, ctx);
		await store.propose({ ...other, offer }, ctx);
		await store.propose({ ...another, offer: { ...offer, board: another.board } }, ctx);
	}, context);
	await k.reload();
	await k.host.root(async (ctx) => {
		const store = await ctx.get(DashboardStore, {});
		assert.equal(await store.load(key, ctx), null);
		assert.deepEqual(await store.proposal(key, ctx), { ...offer, id: "new" });
		for (const mismatch of [
			{ id: offer.id },
			{ base: 1 },
			{ home: "moved" },
			{ binding: { ...binding, session: ids.session("other") } },
		])
			await assert.rejects(store.register({ ...registration, id: "new", ...mismatch }, ctx));
		const edited = { ...binding, recipe: { ...recipe, title: "Reviewed", refresh: 60 as const } };
		await store.register({ ...registration, id: "new", binding: edited }, ctx);
		await assert.rejects(store.register({ ...registration, id: "new" }, ctx));
		assert.deepEqual(await store.load(key, ctx), edited);
		assert.equal(await store.auto({ ...key, base: offer.base, home: offer.home, binding: edited }, ctx), false);
		await store.propose({ ...key, offer }, ctx);
		assert.equal(await store.proposal(key, ctx), null);
		now = offer.expiresAt - 1;
		assert.deepEqual(await store.proposal(other, ctx), offer);
		now++;
		await assert.rejects(store.register({ ...registration, ...other }, ctx));
		assert.equal(await store.proposal(other, ctx), null);
		await store.sweep({}, ctx);
		now--;
		assert.equal(await store.proposal(another, ctx), null);
		now = 1_000_000;
		for (const clear of [
			() => store.dismiss({ ...other, id: offer.id }, ctx),
			() => store.forgetPersons({ persons: [other.person] }, ctx),
			() => store.forgetSession({ session: offer.session }, ctx),
			() => store.clear({ board: other.board }, ctx),
			() => store.remove(other, ctx),
			() => store.save({ ...other, binding }, ctx),
		]) {
			await store.propose({ ...other, offer }, ctx);
			assert.deepEqual(await store.proposal(other, ctx), offer);
			await clear();
			assert.equal(await store.proposal(other, ctx), null);
		}
		// A session at its cap can replace an existing draft, but cannot allocate another slot.
		const recipients = Array.from({ length: 17 }, (_, i) => ({ ...key, person: ids.person(`reader-${i}`) }));
		for (const recipient of recipients) await store.propose({ ...recipient, offer }, ctx);
		assert.equal(await store.proposal(recipients[16]!, ctx), null);
		await store.propose({ ...recipients[15]!, offer: { ...offer, id: "replaced" } }, ctx);
		assert.equal((await store.proposal(recipients[15]!, ctx))?.id, "replaced");
	}, context);
});

it("never infers auto from a save; reloads only an exact opt-in and revokes it on disable, replacement or deletion", async (t) => {
	const root = fileURLToPath(new URL("../", import.meta.url));
	const k = await kindServer(
		{ name: strataPlugin.name, root, server: defineFacet((host) => serveDashboardStore(host)) },
		BoardKind,
		context,
	);
	t.after(() => k.close());
	const key = { board: ids.thing("live", BoardKind), person: ids.person("recipient") };
	const live: DashboardBinding = { ...binding, recipe: { ...recipe, refresh: 60 } };
	const scope = { ...key, base: 1, home: "home", binding: live };
	const enabled = { ...scope, enabled: true };
	await k.host.root(async (ctx) => {
		const store = await ctx.get(DashboardStore, {});
		await assert.rejects(store.setAuto(enabled, ctx));
		await store.save({ ...key, binding }, ctx);
		await assert.rejects(store.setAuto({ ...enabled, binding }, ctx));
		await store.save({ ...key, binding: live }, ctx);
		assert.equal(await store.auto(scope, ctx), false);
		await store.setAuto(enabled, ctx);
	}, context);
	await k.reload();
	await k.host.root(async (ctx) => {
		const store = await ctx.get(DashboardStore, {});
		assert.equal(await store.auto(scope, ctx), true);
		const changed = { ...live, bindings: live.bindings.map((b) => ({ ...b, fingerprint: "changed" })) };
		for (const mismatch of [
			{ board: ids.thing("different", BoardKind) },
			{ person: ids.person("other") },
			{ base: 2 },
			{ home: "moved" },
			{ binding: changed },
			{ binding: { ...live, session: ids.session("different") } },
		])
			assert.equal(await store.auto({ ...scope, ...mismatch }, ctx), false);
		await assert.rejects(store.setAuto({ ...enabled, binding: changed }, ctx));
		await store.disableAuto(key, ctx);
		assert.equal(await store.auto(scope, ctx), false);
		for (const clear of [
			() => store.save({ ...key, binding: live }, ctx),
			() => store.remove(key, ctx),
			() => store.clear({ board: key.board }, ctx),
			() => store.forgetSession({ session: live.session }, ctx),
			() => store.forgetPersons({ persons: [key.person] }, ctx),
		]) {
			await store.save({ ...key, binding: live }, ctx);
			await store.setAuto(enabled, ctx);
			await clear();
			assert.equal(await store.auto(scope, ctx), false);
		}
	}, context);
});

const overlay = {
	id: "both",
	title: "Together",
	group: "Overview",
	display: "line",
	operation: "overlay",
	inputs: [first.id, second.id],
	unit: "count",
} as const;
const layout: DashboardPresentation = {
	views: [
		{ ...overlay, inputs: [...overlay.inputs] },
		{
			id: "fraction",
			title: "Relative",
			display: "value",
			unit: "%",
			operation: "percent",
			inputs: [second.id, first.id],
			align: "singleton",
		},
	],
	sourceHints: [
		{ alias: "left", server: "Example Metrics", tool: "read_counts" },
		{ alias: "right", server: "Example Monitor", tool: datadogTool },
	],
};
it("keeps views separate from legacy queries and rejects hidden inputs, incompatible units and unsafe source hints", () => {
	assert.ok(validPresentation(recipe, layout));
	assert.ok(validPresentation(recipe, {}));
	assert.ok(!validRecipe({ ...recipe, ...layout }));
	for (const operation of ["sum", "difference", "ratio", "percent", "overlay"]) {
		const unit = operation === "ratio" ? "scalar" : operation === "percent" ? "%" : "count";
		assert.ok(validPresentation(recipe, { views: [{ ...overlay, operation, unit }] }));
	}
	for (const changes of [
		{ inputs: [first.id] },
		{ inputs: [first.id, first.id, second.id] },
		{ inputs: [first.id, "otherView"] },
		{ operation: "eval" },
		{ operation: "ratio" },
		{ align: "position" },
		{ unit: "ms" },
		{ source: "secret" },
	])
		assert.ok(!validPresentation(recipe, { views: [{ ...overlay, ...changes }] }));
	assert.ok(!validViews({ panels: [first, { ...second, unit: "ms" }], views: layout.views }));
	assert.ok(!validPresentation(recipe, { views: [overlay, overlay] }));
	assert.ok(
		!validPresentation(recipe, { views: Array.from({ length: 17 }, (_, i) => ({ ...overlay, id: `v${i}` })) }),
	);
	const hint = layout.sourceHints![0]!;
	for (const changes of [
		{ alias: "missing" },
		{ tool: "delete_metrics" },
		{ tool: datadogTool },
		{ server: "Bearer hidden" },
		{ server: "https://example.invalid" },
		{ server: "a".repeat(32) },
		{ server: "00000000-0000-0000-0000-000000000000" },
		{ source: "private" },
		{ fingerprint: "hidden" },
	])
		assert.ok(!validPresentation(recipe, { sourceHints: [{ ...hint, ...changes }] }));
	assert.ok(!validPresentation(recipe, { sourceHints: [hint, hint] }));
	assert.ok(!validPresentation(recipe, { ...layout, binding }));
});

it("persists presentation only with the addressed draft or exact saved recipe, including across legacy writes", async (t) => {
	let now = 1_000_000;
	const root = fileURLToPath(new URL("../", import.meta.url));
	const current = Effect.sync(() => now);
	const k = await kindServer(
		{ name: strataPlugin.name, root, server: defineFacet((host) => serveDashboardStore(host, current)) },
		BoardKind,
		context,
	);
	t.after(() => k.close());
	const key = { board: ids.thing("layout", BoardKind), person: ids.person("reader") };
	const offer = {
		board: key.board,
		id: "prop",
		home: "home",
		base: 2,
		session: binding.session,
		recipe,
		expiresAt: ids.epochMs(now + proposalTtl),
	};
	const saved = { ...key, session: binding.session, recipe };
	const draft = { ...saved, proposal: offer.id };
	const changed = { ...binding, recipe: { ...recipe, title: "Amended" } };
	const accept = { ...key, id: offer.id, base: offer.base, home: offer.home, binding };
	await k.host.root(async (ctx) => {
		const store = await ctx.get(DashboardStore, {});
		await store.propose({ ...key, offer, presentation: layout }, ctx);
		assert.deepEqual(await store.presentation(draft, ctx), layout);
		for (const mismatch of [
			{ person: ids.person("other") },
			{ session: ids.session("other") },
			{ proposal: "previous" },
			{ recipe: changed.recipe },
		])
			assert.equal(await store.presentation({ ...draft, ...mismatch }, ctx), null);
		assert.equal(await store.presentation(saved, ctx), null);
		await assert.rejects(store.register({ ...accept, binding: changed }, ctx));
		await store.register(accept, ctx);
		assert.equal(await store.presentation(draft, ctx), null);
		assert.deepEqual(await store.presentation(saved, ctx), layout);
	}, context);
	await k.reload();
	await k.host.root(async (ctx) => {
		const store = await ctx.get(DashboardStore, {});
		now = offer.expiresAt;
		await store.sweep({}, ctx);
		assert.deepEqual(await store.presentation(saved, ctx), layout);
		await store.save({ ...key, binding }, ctx);
		await assert.rejects(store.save({ ...key, binding: changed }, ctx));
		await assert.rejects(
			store.save(
				{
					...key,
					binding,
					presentation: { sourceHints: [{ alias: "left", server: "Example Metrics", tool: "get_counts" }] },
				},
				ctx,
			),
		);
		assert.deepEqual(await store.presentation(saved, ctx), layout);
		await store.save({ ...key, binding: changed, presentation: layout }, ctx);
		assert.equal(await store.presentation(saved, ctx), null);
		assert.deepEqual(await store.presentation({ ...saved, recipe: changed.recipe }, ctx), layout);
		await store.save({ ...key, binding, presentation: {} }, ctx);
		assert.equal(await store.presentation(saved, ctx), null);
		await store.remove(key, ctx);
		now = 1_000_000;
		await store.propose({ ...key, offer, presentation: layout }, ctx);
		now = offer.expiresAt;
		assert.equal(await store.presentation(draft, ctx), null);
		await store.sweep({}, ctx);
		await store.save({ ...key, binding }, ctx);
		assert.equal(await store.presentation(saved, ctx), null);
	}, context);
});
