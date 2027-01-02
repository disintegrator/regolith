import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, checkValue } from "@earendil-works/pi-roam/v1";
import { dashboardArgs, dashboardWindow } from "../source/dashboard-args.ts";
import { importDashboard } from "../source/dashboard-import.ts";
import { dashboardTool } from "../worker-dashboard.ts";

async function draft(json?: string, example?: "multi-source") {
	// No worker capabilities: even a read would fail.
	const reply = await dashboardTool.execute(
		{ ...(json === undefined ? {} : { json }), ...(example ? { example } : {}) },
		undefined as never,
		BACKGROUND_CONTEXT,
	);
	const value = reply.structuredOutput;
	assert.ok(value);
	assert.equal(checkValue(dashboardTool.structuredOutputSchema, value), undefined);
	return value;
}

it("returns a replay-safe multi-source starter that round-trips through the editor", async () => {
	assert.equal(dashboardTool.replay, "safe");
	const starter = await draft();
	assert.ok(starter.valid);
	const { recipe } = importDashboard(starter.json);
	assert.equal(recipe.refresh, 0);
	assert.deepEqual(
		recipe.panels.map((p) => p.source),
		["east", "west"],
	);
	assert.ok(recipe.panels.every((p) => p.query.kind === "json"));
	assert.deepEqual(await draft(starter.json), starter);
});

it("converts redacted widgets, keeps warnings and replaces filter defaults", async () => {
	const json = JSON.stringify({
		id: "discard-id",
		title: "Example",
		template_variables: [{ name: "site", default: "discard-value" }],
		widgets: [
			{ definition: { type: "timeseries", requests: [{ q: "sum:example.metric{$site}" }] } },
			{ definition: { type: "note", content: "discard-note" } },
		],
	});
	const result = await draft(json);
	assert.ok(result.valid);
	assert.doesNotMatch(JSON.stringify(result), /discard-/);
	assert.match(result.warnings.join(" "), /skipped/);
	const { recipe } = importDashboard(result.json);
	assert.equal(recipe.filters[0]?.value, "REPLACE_ME");
	assert.deepEqual(recipe.panels[0]?.query, { kind: "datadog", query: "sum:example.metric{site:${site}}" });
	const portable = await draft(result.json.replace("REPLACE_ME", "discard-value"));
	assert.ok(portable.valid);
	assert.equal(portable.json, result.json);
});

it("rejects malformed JSON, unresolved placeholders and private bindings without echoing input", async () => {
	const starter = await draft();
	assert.ok(starter.valid);
	const { recipe } = importDashboard(starter.json);
	for (const input of [
		"{discard-parse",
		starter.json.replace("${from}", "${unknown}"),
		JSON.stringify({ ...recipe, bindings: [{ source: "discard-id" }] }),
	]) {
		const result = await draft(input);
		assert.equal(result.valid, false);
		assert.doesNotMatch(JSON.stringify(result), /discard-|unknown/);
	}
});

it("checks a direct + mapped dashboard with two shared inputs offline", async () => {
	const starter = await draft(undefined, "multi-source");
	assert.ok(starter.valid);
	const { recipe, presentation } = importDashboard(starter.json);
	assert.equal(recipe.refresh, 0);
	assert.deepEqual(
		recipe.panels.map((p) => p.query.kind),
		["datadog", "json"],
	);
	const window = dashboardWindow(recipe.minutes, Date.UTC(2000, 0, 1));
	const [direct, mapped] = recipe.panels.map((p) => dashboardArgs(p, window, recipe.filters));
	assert.deepEqual(direct?.queries, ["sum:example.sent{*}.as_count()"]);
	assert.deepEqual(mapped, { metric: "example.received", start: window.from, end: window.to, stepMs: 60000 });
	assert.deepEqual(
		presentation?.sourceHints?.map((h) => h.alias),
		recipe.panels.map((p) => p.source),
	);
	assert.deepEqual(
		presentation?.views?.map((v) => [v.operation, ...v.inputs]),
		[
			["overlay", "sent", "received"],
			["ratio", "received", "sent"],
		],
	);
	assert.equal(presentation?.views?.[1]?.align, "singleton");
	const overlay = presentation?.views?.[0];
	assert.ok(overlay);
	assert.deepEqual(await draft(starter.json), starter);
	assert.equal((await draft(starter.json, "multi-source")).valid, false);
	for (const change of [
		{ sourceHints: [{ alias: "sender", server: "https://discard.invalid", tool: "get_datadog_metric" }] },
		{ views: [{ ...overlay, inputs: ["discard"] }] },
		{ views: Array.from({ length: 17 }, (_, i) => ({ ...overlay, id: `discard${i}` })) },
	]) {
		const result = await draft(JSON.stringify({ ...recipe, presentation: change }));
		assert.equal(result.valid, false);
		assert.doesNotMatch(JSON.stringify(result), /discard/);
	}
});
