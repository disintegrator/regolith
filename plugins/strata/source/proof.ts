// Test-only feasibility probe. No facet imports this module. Only the reviewed loopback implementation
// in test/source-fixture.ts is known to be read-only; pi.mcp does not attest that property.
import { isDeepStrictEqual } from "node:util";
import {
	type Context as CallContext,
	type Ctx,
	type PiRoamPrincipal,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { type McpServerId, McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { getThingWith } from "@earendil-works/pi-roam/v1/worker/harness";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { denial, fromRoam, refusal, runRoam } from "../../../shared/roam.ts";
import { type BoardId, BoardKind } from "../contract.ts";

// This is the complete allowlist. Only the number of one-second buckets goes over the wire.
const seconds = { minimum: 1, maximum: 60 };
const count = { minimum: 0, maximum: 1_000_000 };
export const reviewed = {
	name: "read_counts_v1",
	inputSchema: {
		type: "object",
		additionalProperties: false,
		required: ["seconds"],
		properties: { seconds: { type: "integer", ...seconds } },
	},
	outputSchema: {
		type: "object",
		additionalProperties: false,
		required: ["counts"],
		properties: { counts: { type: "array", minItems: 1, maxItems: 60, items: { type: "integer", ...count } } },
	},
};
const Input = Schema.Struct({ seconds: Schema.Int.check(Schema.isBetween(seconds)) });
const Result = Schema.Struct({
	isError: Schema.optionalKey(Schema.Literal(false)),
	content: Schema.Tuple([]),
	structuredContent: Schema.Struct({
		counts: Schema.Array(Schema.Int.check(Schema.isBetween(count))).check(Schema.isMaxLength(60)),
	}),
});
const strict = { onExcessProperty: "error" } as const;
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Test authority, never a worker argument, board field or saved token. A fresh grant permits one attempt. */
export type Approval = {
	readonly session: SessionId;
	readonly board: BoardId;
	readonly revision: number;
	readonly source: McpServerId;
	readonly readOnly: boolean;
	readonly seconds: number;
	readonly expiresAt: number;
	readonly revoked: AbortSignal;
};

class Worker extends Context.Service<Worker, Ctx<PiRoamPrincipal>>()("regolith/strata/source/Worker") {}

/** The disposable test rig supplies the decision out of band and simulates its clock. */
export function authorize(approval: Approval | undefined, now: () => number) {
	const grant = approval && { ...approval };
	let spent = false;
	const read = Effect.fnUntraced(function* (request: unknown) {
		const ctx = yield* Worker;
		if (!grant?.readOnly || spent || ctx.principal?.kind !== "worker" || ctx.principal.session !== grant.session)
			return yield* denial("No read approval for this worker.");
		spent = true;
		const args = yield* Schema.decodeUnknownEffect(Input)(request, strict).pipe(
			Effect.mapError(() => refusal("Invalid window.")),
		);
		const valid = () => !grant.revoked.aborted && now() < grant.expiresAt && args.seconds === grant.seconds;
		if (!valid()) return yield* denial("Approval not valid.");

		const board = yield* fromRoam(() => getThingWith(BoardKind, grant.board, "edit", ctx));
		if (board.manifest.value.revision !== grant.revision) return yield* denial("Board changed.");
		const source = yield* fromRoam(() => getThingWith(McpServerKind, grant.source, "use", ctx));
		yield* fromRoam((call) => until(source.status, (status) => status.kind !== "connecting", call));
		const allowed = () =>
			valid() &&
			board.state.value.kind === "live" &&
			board.granted.has("edit") &&
			board.manifest.value.revision === grant.revision &&
			source.state.value.kind === "live" &&
			source.granted.has("use") &&
			source.status.value.kind === "connected" &&
			source.tools.value.filter(({ name }) => name === reviewed.name).length === 1 &&
			isDeepStrictEqual(source.inputSchemas.value[reviewed.name], reviewed.inputSchema) &&
			isDeepStrictEqual(source.outputSchemas.value[reviewed.name], reviewed.outputSchema);
		if (!allowed()) return yield* denial("Read not available.");
		const result = yield* fromRoam((call) => source.call({ tool: reviewed.name, arguments: args }, call));
		if (!allowed()) return yield* denial("Read withdrawn.");
		// Pi has buffered the MCP reply already. Bound the whole result before decoding or retaining any of it.
		const json = yield* encode(result).pipe(Effect.mapError(() => refusal("Invalid reply.")));
		if (Buffer.byteLength(json) > 384) return yield* refusal("Reply too large.");
		const {
			structuredContent: { counts },
		} = yield* Schema.decodeUnknownEffect(Result)(result, strict).pipe(
			Effect.mapError(() => refusal("Invalid reply.")),
		);
		if (counts.length !== args.seconds) return yield* refusal("Incomplete reply.");
		return counts;
	});
	return (ctx: Ctx<PiRoamPrincipal>, request: unknown, call: CallContext = ctx) =>
		runRoam(
			read(request).pipe(
				Effect.provideService(Worker, ctx),
				Effect.timeout(2_000),
				Effect.mapError(() => refusal("Source read refused.")),
			),
			call,
		);
}
