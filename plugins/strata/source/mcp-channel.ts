// The running worker holds this server object. No server or page ever opens the worker.
import { createHash } from "node:crypto";
import { arr, bool, evolve, oneOf, int, method, nullable, obj, Server, SessionId } from "@earendil-works/pi-roam/v1";
import { McpPlan, Receipt } from "../contract.ts";
import { Key } from "../model.ts";
import { strataPlugin } from "../plugin.ts";

import { mcpLimits } from "./datadog-template.ts";
export { mcpLimits };
// Match only against IDs already in this worker's holds. No server name or ID sent to unrelated sessions.
export function mcpSelector(id: string, session: SessionId) {
	return createHash("sha256").update(session).update("\0").update(id).digest("hex");
}

const values = arr(nullable(int({ min: 0, max: Number.MAX_SAFE_INTEGER })), {
	min: mcpLimits.buckets,
	max: mcpLimits.buckets,
});
export const McpChannelV1 = strataPlugin.remote("mcp-channel", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { allowed: nullable(Key), missing: bool(), pending: nullable(Key) },
	methods: {
		report: method(obj({ sources: arr(obj({ id: Key, fingerprint: Key }), { max: 1 }) })),
		claim: method(Receipt, McpPlan),
		validate: method(Receipt, bool()),
		finish: method(obj({ id: Key, values: nullable(values) })),
	},
});
export const McpChannel = evolve(McpChannelV1, (e) =>
	e.addMembers({ methods: { fail: method(obj({ id: Key, reason: oneOf("reply", "tool") })) } }),
);
