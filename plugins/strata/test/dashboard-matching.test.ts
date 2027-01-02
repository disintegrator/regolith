import assert from "node:assert/strict";
import { it } from "node:test";
import { hintedSources } from "../dashboard-matching.ts";
import type { DashboardRecipe } from "../source/dashboard-recipe.ts";
import { datadogTool } from "../source/datadog-template.ts";

const recipe: DashboardRecipe = {
	version: 1,
	title: "Layout",
	minutes: 30,
	refresh: 60,
	filters: [],
	panels: ["counts", "peaks"].map((source) => ({
		id: source,
		title: source,
		source,
		display: "line",
		unit: "count",
		aggregation: "avg",
		query: {
			kind: "json",
			args: '{"from":"${from}","to":"${to}"}',
			rows: "rows",
			time: "at",
			value: "value",
			timestamp: "ms",
		},
	})),
};
const server = { name: "Example source", id: "unrelated-to-name" };
const tools = ["read_counts", "get_metrics"].map((name, index) => ({
	name,
	fingerprint: `schema-${index}`,
	inputSchema: "{}",
}));
const hints = tools.map(({ name }, i) => ({ alias: recipe.panels[i].source, server: server.name, tool: name }));
it("uses catalog IDs and fingerprints for two distinct hinted tools on one named server", async () => {
	const checked: string[] = [];
	const result = await hintedSources(
		recipe,
		{ sourceHints: hints.toReversed() },
		[{ name: "Other", id: "other" }, server],
		async (id) => {
			checked.push(id);
			return tools;
		},
	);
	assert.deepEqual(checked, [server.id]);
	assert.deepEqual(
		result,
		hints.map(({ alias, tool }, i) => ({
			alias,
			tool,
			source: server.id,
			name: server.name,
			fingerprint: tools[i].fingerprint,
		})),
	);
});
it("refuses collisions, partial matches and wrong-case names without switching destinations", async () => {
	const presentation = { sourceHints: hints };
	for (const rows of [
		[server, { ...server, id: "ambiguous" }],
		[server, { ...server, name: "other" }],
		[{ ...server, name: server.name.toLowerCase() }],
	]) {
		assert.equal(await hintedSources(recipe, presentation, rows, async () => assert.fail("ambiguous lookup")), null);
	}
	for (const listing of [
		[],
		tools.slice(0, 1),
		[...tools, tools[0]],
		[tools[0], { ...tools[1], name: tools[1].name.toUpperCase() }],
	]) {
		assert.equal(await hintedSources(recipe, presentation, [server], async () => listing), null);
	}
	assert.equal(await hintedSources(recipe, { sourceHints: [hints[0]] }, [server], async () => tools), null);
});
it("rejects unknown operations, incompatible adapters and extra hint fields before listing tools", async () => {
	for (const changed of [
		{ tool: "write_counts" },
		{ tool: "inspect" },
		{ tool: datadogTool },
		{ args: "{}" },
		{ trustReadOnly: true },
		{ alias: "unknown" },
	]) {
		const sourceHints = [{ ...hints[0], ...changed }, hints[1]];
		assert.equal(
			await hintedSources(recipe, { sourceHints }, [server], async () => assert.fail("invalid hint")),
			null,
		);
	}
});
