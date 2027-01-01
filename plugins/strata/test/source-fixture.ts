// A disposable, stateless, loopback-only MCP endpoint. No files, remote requests or mutable application data.
import { once } from "node:events";
import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import * as Schema from "effect/Schema";
import { reviewed } from "../source/proof.ts";

const rpc = Schema.decodeUnknownSync(
	Schema.Struct({
		jsonrpc: Schema.Literal("2.0"),
		id: Schema.optionalKey(Schema.Union([Schema.Finite, Schema.String])),
		method: Schema.String,
		params: Schema.optionalKey(Schema.Unknown),
	}),
);
const read = Schema.decodeUnknownSync(
	Schema.Struct({
		name: Schema.Literal("read_counts_v1"),
		arguments: Schema.Struct({ seconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })) }),
	}),
);

export async function fixture() {
	const calls: unknown[] = [];
	const behavior = {
		tool: { ...reviewed, annotations: { readOnlyHint: true } },
		reply: (seconds: number): Promise<unknown> =>
			Promise.resolve({
				content: [],
				structuredContent: { counts: Array.from({ length: seconds }, (_, i) => i * 2) },
			}),
	};
	const http = createServer(async (req, res) => {
		if (req.method !== "POST" || req.url !== "/mcp") return void res.writeHead(405).end();
		try {
			const { id, method, params } = rpc(await json(req));
			const answer = (result: unknown) =>
				res
					.writeHead(200, { "content-type": "application/json" })
					.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
			switch (method) {
				case "initialize":
					return void answer({
						protocolVersion: "2025-06-18",
						capabilities: { tools: {} },
						serverInfo: { name: "counts", version: "1" },
					});
				case "notifications/initialized":
				case "notifications/cancelled":
					return void res.writeHead(202).end();
				case "tools/list":
					return void answer({ tools: [behavior.tool] });
				case "tools/call": {
					calls.push(params);
					const { arguments: args } = read(params, { onExcessProperty: "error" });
					return void answer(await behavior.reply(args.seconds));
				}
				default:
					return void res.writeHead(400).end();
			}
		} catch {
			res.writeHead(400).end();
		}
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening", { signal: AbortSignal.timeout(2_000) });
	const address = http.address();
	if (!address || typeof address === "string") throw new Error("Missing fixture port");
	return {
		url: `http://127.0.0.1:${address.port}/mcp`,
		calls,
		behavior,
		close: async () => {
			http.closeAllConnections();
			await http[Symbol.asyncDispose]();
		},
	};
}
