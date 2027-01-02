// Two separate synthetic MCP things, sharing only the HTTP protocol fixture and an ordered call log.
import * as Schema from "effect/Schema";
import type { DashboardPresentation, DashboardRecipe } from "../source/dashboard-recipe.ts";
import { fixture, response, tool } from "./mcp-fixture.ts";

export const recipe: DashboardRecipe = {
	version: 1,
	title: "Private fixture dashboard",
	minutes: 15,
	refresh: 60,
	filters: [{ name: "site", label: "Site", value: "demo" }],
	panels: ["left", "right"].map((alias, i) => ({
		id: `panel-${alias}`,
		source: alias,
		title: `Panel ${i + 1}`,
		group: "Summary",
		display: "line",
		unit: "count",
		aggregation: "sum",
		query: {
			kind: "json",
			args: JSON.stringify({ start: "${from}", end: "${to}", sample: `${alias}:\${site}` }),
			rows: "rows",
			time: "t",
			value: "v",
			label: "label",
			timestamp: "ms",
		},
	})),
};
const call = Schema.Struct({
	name: Schema.String,
	arguments: Schema.Struct({ start: Schema.Int, end: Schema.Int, sample: Schema.String }),
});
const decode = Schema.decodeUnknownSync(call, { onExcessProperty: "error" });
export async function endpoint(alias: "left" | "right", order: string[]) {
	const local = await fixture();
	const name = alias === "left" ? "read_metrics" : "read_counts";
	const properties = {
		...tool.inputSchema.properties,
		start: { type: "integer" },
		end: { type: "integer" },
		sample: { type: "string" },
	};
	local.behavior.tool = {
		...tool,
		name,
		inputSchema: { type: "object", properties, required: ["start", "end", "sample"] },
	};
	const offset = alias === "left" ? 0 : 100;
	local.behavior.reply = async () => {
		order.push(alias);
		const {
			arguments: { start, end },
		} = decode(local.calls.at(-1));
		const rows = Array.from({ length: Math.min(60, (end - start) / 60_000) }, (_, i) =>
			["north", "south"].map((label, j) => ({ label, t: start + i * 60_000, v: offset + 20 * j + i })),
		).flat();
		return { content: [], structuredContent: { rows, unused: "private diagnostic" } };
	};
	return { ...local, alias, name };
}

// Two incompatible row layouts: milliseconds on the left, nested seconds on the right.
const [direct, mapped] = recipe.panels;
export const historyRecipe: DashboardRecipe = {
	...recipe,
	panels: [
		direct!,
		{
			...mapped!,
			query: {
				kind: "json",
				args: JSON.stringify({ start: "${from}", end: "${to}", sample: "right:${site}" }),
				series: "payload.groups",
				rows: "points",
				label: "group",
				time: "sec",
				value: "reading",
				timestamp: "s",
			},
		},
	],
};
const both = historyRecipe.panels.map((panel) => panel.id);
export const presentation: DashboardPresentation = {
	views: [
		{ id: "direct", title: "Original", display: "line", unit: "count", operation: "overlay", inputs: [both[0]!] },
		{ id: "mapped", title: "Mapped", display: "points", unit: "count", operation: "overlay", inputs: [both[1]!] },
		{ id: "combined", title: "Both", display: "line", unit: "count", operation: "overlay", inputs: both },
		{
			id: "ratio",
			title: "Relative",
			display: "line",
			unit: "scalar",
			operation: "ratio",
			inputs: both,
			align: "label",
		},
	],
};
export function mappedReply(request: unknown) {
	const {
		arguments: { start, end },
	} = decode(request);
	// Opposite label order, one absent minute, one zero denominator. Never align by position.
	const groups = ["south", "north"].map((group) => ({
		group,
		points: Array.from({ length: Math.min(60, (end - start) / 60_000) }, (_, i) => ({
			sec: start / 1000 + i * 60,
			reading: group === "south" ? 4 : i === 1 ? 0 : 2,
		})).filter((_, i) => group === "south" || i !== 2),
	}));
	return { content: [], structuredContent: { payload: { groups }, unused: "private mapped diagnostic" } };
}

// Reuse the synthetic MCP envelope. Only the rows inside it change for a grouped query.
export const groupedQuery = "sum:synthetic{place:${site}} by {site}.weighted()";
export function groupedReply(from: number) {
	const rows = ["east", "west"].map((scope, index) => ({
		expression: "sum:synthetic{place:demo} by {site}.weighted()",
		scope: `site:${scope}`,
		start_time: new Date(from).toISOString(),
		interval_ms: 60_000,
		point_count: 3,
		values: index === 0 ? "3,null,0" : "0,7,1",
	}));
	return groupedEnvelope(rows);
}

// 260 lines, 7,800 samples. Each individual call fits one panel; only the worker's projection is large.
export const widths = [13, 38, 40, 41, 42, 43, 43];
export const largeRecipe: DashboardRecipe = {
	...recipe,
	refresh: 0,
	minutes: 30,
	panels: widths.map((_, i) => ({
		...recipe.panels[1]!,
		id: `panel-${i}`,
		title: `Panel ${i}`,
		group: i < 3 ? "First" : "Second",
		query: { kind: "datadog", query: groupedQuery.replace("synthetic", `synthetic.${i}`) },
	})),
};
export const scope = (line: number) => `site:${"x".repeat(100)}-${line}`;
export function largeReply(from: number, panel: number) {
	return groupedEnvelope(
		Array.from({ length: widths[panel]! }, (_, line) => ({
			expression: `sum:synthetic.${panel}{place:demo} by {site}.weighted()`,
			scope: scope(line),
			start_time: new Date(from).toISOString(),
			interval_ms: 60_000,
			point_count: 30,
			values: Array.from({ length: 30 }, (_, i) => (i === 1 ? "null" : panel * 10000 + line * 100 + i)).join(","),
		})),
	);
}

function groupedEnvelope(rows: unknown[]) {
	const envelope = response();
	const block = envelope.content[0]!;
	block.text = block.text.replace(
		/<JSON_DATA>\n.*\n<\/JSON_DATA>/,
		`<JSON_DATA>\n${JSON.stringify(rows)}\n</JSON_DATA>`,
	);
	return envelope;
}
