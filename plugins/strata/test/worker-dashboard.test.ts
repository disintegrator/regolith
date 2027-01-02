import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, checkValue } from "@earendil-works/pi-roam/v1";
import { importDashboard } from "../source/dashboard-import.ts";
import { dashboardTool } from "../worker-dashboard.ts";

async function draft(json?: string) {
	// No worker capabilities: even a read would fail.
	const reply = await dashboardTool.execute(
		json === undefined ? {} : { json },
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
