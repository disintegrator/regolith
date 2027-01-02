// Discover only what pi.mcp already holds as the session's agents. Never follow an alias,
// look up a newly supplied ID, start a connection or forward a server's instructions.
import { randomUUID } from "node:crypto";
import { type NativeWatchable, type SessionId, withTicks } from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import type { HeldThing, Holding } from "@earendil-works/pi-roam/v1/worker/harness";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { valuesOf } from "../../../shared/watching.ts";
import { clockField, safeKey } from "./dashboard-recipe.ts";
import { dashboardFingerprint } from "./dashboard-schema.ts";
import { dashboardToolAllowed } from "./dashboard-tools.ts";

const record = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
const types = new Set(["string", "number", "integer", "array", "object", "boolean", "null"]);
// A flat field hint, not the argument schema. No descriptions, examples, defaults,
// nested schema content, unrecognized types or values supplied by the source.
export function dashboardHints(input: unknown) {
	if (!record(input) || input.type !== "object" || !record(input.properties)) return;
	const properties: Record<string, { type?: string }> = Object.create(null);
	const required: string[] = [];
	for (const [key, prop] of Object.entries(input.properties)) {
		if (!/^[a-zA-Z0-9_-]{1,64}$/.test(key) || !safeKey(key)) continue;
		const type = record(prop) ? prop.type : undefined;
		properties[key] = typeof type === "string" && types.has(type) ? { type } : {};
		if (Array.isArray(input.required) && input.required.includes(key)) required.push(key);
	}
	const clock = Object.keys(properties).map(clockField);
	if (!clock.includes("from") || !clock.includes("to")) return;
	const text = JSON.stringify({ type: "object", properties, required });
	return Buffer.byteLength(text) <= 8192 ? text : undefined;
}

export interface Inventory {
	session: SessionId;
	held: NativeWatchable<Holding | null | undefined>;
}
function candidates({ session, held }: Inventory) {
	const holding = held.value;
	if (!holding || holding.here.state.value.kind !== "live" || holding.agent.state.value.kind !== "live") return [];
	// The harness publishes each slot with an erased type; narrow only the exact
	// thing kind. A previous grant alone doesn't imply that the reference is live.
	const servers = holding.things.get(McpServerKind.name) ?? [];
	return servers
		.flatMap((row) => {
			if (
				row.kind !== McpServerKind.name ||
				row.workspace !== session ||
				!row.granted.has("use") ||
				row.ref.state.value.kind !== "live"
			)
				return [];
			const server = row as unknown as HeldThing<typeof McpServerKind>;
			const source = withTicks(server.ref, "use");
			return source ? [{ id: server.thing, source }] : [];
		})
		.slice(-16);
}
type Candidate = ReturnType<typeof candidates>[number];

function describe(inventory: Inventory, { id, source }: Candidate) {
	const stop = new AbortController();
	const status = source.status.value;
	const name = source.name.value;
	const tools = source.tools.value;
	const inputs = source.inputSchemas.value;
	const outputs = source.outputSchemas.value;
	const unchanged = () =>
		!stop.signal.aborted &&
		source.state.value.kind === "live" &&
		source.granted.has("use") &&
		source.status.value === status &&
		source.name.value === name &&
		source.tools.value === tools &&
		source.inputSchemas.value === inputs &&
		source.outputSchemas.value === outputs;
	const current = () => unchanged() && candidates(inventory).some((c) => c.id === id && c.source === source);
	const available = [];
	if (status.kind === "connected" && tools.length <= 4096) {
		const names = new Set<string>();
		const duplicates = new Set<string>();
		for (const tool of tools) {
			if (!dashboardToolAllowed(tool.name)) continue;
			if (names.has(tool.name)) duplicates.add(tool.name);
			names.add(tool.name);
		}
		for (const tool of [...names].slice(0, 128)) {
			if (duplicates.has(tool) || !Object.hasOwn(inputs, tool)) continue;
			try {
				const fingerprint = dashboardFingerprint(inputs[tool], outputs[tool], tool);
				const inputSchema = dashboardHints(inputs[tool]);
				if (inputSchema) available.push({ name: tool, fingerprint, inputSchema });
			} catch {
				/* An incompatible or oversize schema excludes that tool. */
			}
		}
	}
	// Save stable fingerprints, never the generation. Reconnect or re-listing
	// invalidates an outstanding approval even for an identical schema.
	const report = { id, generation: randomUUID(), tools: available };
	return {
		name,
		source,
		inputs,
		current,
		report,
		bytes: Buffer.byteLength(JSON.stringify(report)) + 1,
		stop,
	};
}
export type Entry = ReturnType<typeof describe>;

function changes(servers: Candidate[]) {
	const followed = servers.flatMap(({ source }): NativeWatchable<unknown>[] => [
		source.state,
		source.name,
		source.status,
		source.tools,
		source.inputSchemas,
		source.outputSchemas,
	]);
	if (!followed.length) return Stream.succeed(undefined);
	return Stream.zipLatestAll(...followed.map((w) => valuesOf(w).pipe(Stream.catch(() => Stream.succeed(undefined)))));
}

/** The old listing survives changes to other servers only. Aborting a removed
 * listing interrupts every in-flight request whose plan includes that source. */
export function catalog(inventory: Inventory) {
	const entries = new Map<string, Entry>();
	function clear() {
		for (const entry of entries.values()) entry.stop.abort();
		entries.clear();
	}
	function refresh() {
		const servers = candidates(inventory);
		let remaining = 512 * 1024 - 32;
		const keep = new Set<string>();
		for (const candidate of servers) {
			const { id } = candidate;
			let entry = entries.get(id);
			if (!entry?.current()) {
				entry?.stop.abort();
				entries.delete(id);
				try {
					entry = describe(inventory, candidate);
				} catch {
					continue;
				}
			}
			if (entry.bytes > remaining) continue;
			remaining -= entry.bytes;
			keep.add(id);
			entries.set(id, entry);
		}
		for (const [id, entry] of entries)
			if (!keep.has(id)) {
				entry.stop.abort();
				entries.delete(id);
			}
		return [...entries.values()].filter((entry) => entry.report.tools.length).map((entry) => entry.report);
	}
	const reports = valuesOf(inventory.held).pipe(
		Stream.map(() => candidates(inventory)),
		Stream.changesWith((a, b) => a.length === b.length && a.every((s, i) => s.source === b[i]?.source)),
		Stream.switchMap(changes),
		Stream.map(refresh),
		Stream.changesWith((a, b) => a.length === b.length && a.every((s, i) => s === b[i])),
	);
	return { entries, reports, clear };
}
