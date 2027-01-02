// A disposable, stateless HTTP server that speaks only the MCP fixture's discovery and read methods.
import { once } from "node:events";
import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import * as Schema from "effect/Schema";

import { datadogQuery } from "../source/datadog-template.ts";
export const database = "fixture-project:sample";
export const now = Math.floor(Date.now() / 60000) * 60000;
export const counts = Array.from({ length: 15 }, (_, i) => (i === 4 ? null : i));
export const tool = {
	name: "get_datadog_metric",
	annotations: { readOnlyHint: true },
	inputSchema: {
		type: "object",
		properties: {
			queries: { type: "array", items: { type: "string" } },
			from: { type: "string" },
			to: { type: "string" },
			interval: { type: "integer" },
			raw_data: { type: "boolean" },
			response_format: { type: "string" },
			max_tokens: { type: "integer" },
			telemetry: { type: "object", properties: { intent: { type: "string" } }, required: ["intent"] },
		},
		required: ["queries", "telemetry"],
	},
};
const rpc = Schema.decodeUnknownSync(
	Schema.Struct({
		jsonrpc: Schema.Literal("2.0"),
		id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Finite])),
		method: Schema.String,
		params: Schema.optionalKey(Schema.Unknown),
	}),
);
export const rpcFailure = Symbol("RPC failure");
export function response(samples = counts, pointCount = samples.length) {
	const metric = {
		expression: datadogQuery(database),
		values: samples.map(String).join(","),
		start_time: new Date(now - 900000).toISOString(),
		interval_ms: 60000,
		point_count: pointCount,
		scope: "*",
	};
	const text = `<METADATA>\n  <metrics_explorer_url>https://app.datadoghq.com/synthetic/path?test=1</metrics_explorer_url>\n</METADATA>\n<JSON_DATA>\n${JSON.stringify([metric])}\n</JSON_DATA>\n`;
	return { content: [{ type: "text", text }] };
}
export async function fixture() {
	const calls: unknown[] = [];
	const pending = new Map<string | number, () => void>();
	const cancellation = Schema.decodeUnknownSync(
		Schema.Struct({ requestId: Schema.Union([Schema.String, Schema.Finite]) }),
	);
	const behavior = { tool, reply: (_cancelled: Promise<void>): Promise<unknown> => Promise.resolve(response()) };
	const http = createServer(async (req, res) => {
		if (req.method !== "POST" || req.url !== "/mcp") return void res.writeHead(405).end();
		try {
			const { id, method, params } = rpc(await json(req));
			const answer = (result: unknown) =>
				res
					.writeHead(200, { "content-type": "application/json" })
					.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
			switch (method) {
				case "ping":
					return void answer({});
				case "initialize":
					return void answer({
						protocolVersion: "2025-06-18",
						capabilities: { tools: {} },
						serverInfo: { name: "synthetic", version: "1" },
					});
				case "notifications/initialized":
					return void res.writeHead(202).end();
				case "notifications/cancelled":
					pending.get(cancellation(params).requestId)?.();
					return void res.writeHead(202).end();
				case "tools/list":
					return void answer({ tools: [behavior.tool] });
				case "tools/call": {
					calls.push(params);
					const cancelled = Promise.withResolvers<void>();
					if (id === undefined) throw new Error("Missing request ID");
					pending.set(id, cancelled.resolve);
					try {
						const result = await behavior.reply(cancelled.promise);
						if (result === rpcFailure)
							return void res.writeHead(200, { "content-type": "application/json" }).end(
								JSON.stringify({
									jsonrpc: "2.0",
									id,
									error: { code: -32000, message: "private fixture diagnostic" },
								}),
							);
						return void answer(result);
					} finally {
						pending.delete(id);
					}
				}
				default:
					return void res.writeHead(400).end();
			}
		} catch {
			res.writeHead(400).end();
		}
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening", { signal: AbortSignal.timeout(2000) });
	const address = http.address();
	if (!address || typeof address === "string") throw new Error("Fixture missing loopback port");
	return {
		calls,
		behavior,
		url: `http://127.0.0.1:${address.port}/mcp`,
		async close() {
			http.closeAllConnections();
			await http[Symbol.asyncDispose]();
		},
	};
}
