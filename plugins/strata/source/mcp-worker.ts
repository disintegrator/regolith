// Worker only. No tool, model turn, polling or direct MCP server hold. The outbound
// channel makes an already-running worker visible without keeping a worker awake.
import { createHash, randomUUID } from "node:crypto";
import {
	contribute,
	type Ctx,
	epochNow,
	type FacetHost,
	type NativeWatchable,
	type PiRoamPrincipal,
	type Reference,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { getThingWith, HeldThings, type HeldThing, type Holding } from "@earendil-works/pi-roam/v1/worker/harness";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { fromRoam, refusal, runRoam } from "../../../shared/roam.ts";
import { valuesOf } from "../../../shared/watching.ts";
import { BoardKind, type McpPlan } from "../contract.ts";
import { strataPlugin } from "../plugin.ts";
import { datadogRequest, datadogTool, parseDatadogResponse } from "./datadog.ts";
import { datadogFingerprint } from "./datadog-schema.ts";
import { McpChannel, mcpLimits, mcpSelector } from "./mcp-channel.ts";

interface Bridge {
	runtime: WorkerRuntime;
	channel: Reference<typeof McpChannel>;
	held: NativeWatchable<Holding | null | undefined>;
}
class Worker extends Context.Service<Worker, Bridge>()("regolith.strata/McpWorker") {}
const unavailable = () => refusal("Strata: read unavailable.");

// Both the last grant published by the harness and today's grant on the actual
// reference are necessary. Never fall back to looking up an ID from a request.
function selected({ held, channel, runtime }: Bridge) {
	const allowed = channel.allowed.value;
	const holding = held.value;
	if (!allowed || !holding || holding.here.state.value.kind !== "live" || holding.agent.state.value.kind !== "live")
		return;
	const candidates = holding.things
		.get(McpServerKind.name)
		?.filter((t) => t.kind === McpServerKind.name && mcpSelector(t.thing, runtime.session) === allowed);
	if (candidates?.length !== 1) return;
	// Holding erases each slot's reference type. Narrow only after checking the exact kind and ID.
	const server = candidates.at(0) as HeldThing<typeof McpServerKind> | undefined;
	if (server?.workspace !== runtime.session || !server.granted.has("use") || server.ref.state.value.kind !== "live")
		return;
	const source = withTicks(server.ref, "use");
	return source && { source, id: server.thing };
}
type Source = NonNullable<ReturnType<typeof selected>>;

function listing(bridge: Bridge, { source, id }: Source) {
	try {
		const status = source.status.value;
		const tools = source.tools.value;
		if (
			source !== selected(bridge)?.source ||
			status.kind !== "connected" ||
			tools.filter((t) => t.name === datadogTool).length !== 1
		)
			return;
		const input = source.inputSchemas.value;
		const output = source.outputSchemas.value;
		const name = source.name.value;
		const schema = datadogFingerprint(input[datadogTool], output[datadogTool]);
		// A fresh listing invalidates even a byte-identical predecessor's approval.
		const fingerprint = createHash("sha256").update(schema).update(randomUUID()).digest("hex");
		const stop = new AbortController();
		const current = () =>
			!stop.signal.aborted &&
			selected(bridge)?.source === source &&
			status === source.status.value &&
			tools === source.tools.value &&
			input === source.inputSchemas.value &&
			output === source.outputSchemas.value &&
			name === source.name.value;
		return { id, name, fingerprint, source, current, stop };
	} catch {
		return;
	}
}
type Listing = NonNullable<ReturnType<typeof listing>>;

function listings(bridge: Bridge) {
	return valuesOf(bridge.channel.allowed).pipe(
		Stream.switchMap((id) =>
			id === null ? Stream.succeed(undefined) : valuesOf(bridge.held).pipe(Stream.map(() => selected(bridge))),
		),
		Stream.changesWith((a, b) => a?.source === b?.source && a?.id === b?.id),
		Stream.switchMap((server) =>
			server === undefined
				? Stream.succeed(undefined)
				: Stream.zipLatestAll(
						valuesOf(server.source.state),
						valuesOf(server.source.status),
						valuesOf(server.source.tools),
						valuesOf(server.source.name),
						valuesOf(server.source.inputSchemas),
						valuesOf(server.source.outputSchemas),
					).pipe(
						Stream.map(() => listing(bridge, server)),
						Stream.catch(() => Stream.succeed(undefined)),
					),
		),
	);
}

function request(plan: McpPlan) {
	const args = datadogRequest(plan.database, plan.window, epochNow());
	if (
		plan.tool !== datadogTool ||
		plan.query !== args.queries[0] ||
		plan.bytes !== mcpLimits.bytes ||
		plan.timeoutMs !== mcpLimits.timeoutMs ||
		plan.stepMs !== mcpLimits.stepMs ||
		plan.buckets !== mcpLimits.buckets
	)
		throw unavailable().cause;
	return { tool: datadogTool, arguments: args };
}

const toolError = Schema.is(Schema.Struct({ isError: Schema.Literal(true) }));
const read = Effect.fnUntraced(function* (
	bridge: Bridge,
	ctx: Ctx<PiRoamPrincipal>,
	entry: Listing,
	id: string,
	deadline: number,
) {
	const { runtime, channel } = bridge;
	if (ctx.principal?.kind !== "worker" || ctx.principal.session !== runtime.session) return yield* unavailable();
	const plan = yield* fromRoam((call) => channel.claim({ id }, call));
	if (
		plan.id !== id ||
		plan.session !== runtime.session ||
		plan.source !== entry.id ||
		plan.name !== entry.name ||
		plan.fingerprint !== entry.fingerprint ||
		!entry.current()
	)
		return yield* unavailable();
	const args = yield* Effect.try({ try: () => request(plan), catch: unavailable });
	const board = yield* fromRoam(() => getThingWith(BoardKind, plan.board, "edit", ctx));
	const live = () =>
		!runtime.ending &&
		performance.now() < deadline &&
		epochNow() < plan.expiresAt &&
		channel.state.value.kind === "live" &&
		channel.pending.value === id &&
		entry.current() &&
		board.state.value.kind === "live" &&
		board.granted.has("edit") &&
		board.manifest.value.revision === plan.base;
	if (!live() || !(yield* fromRoam((call) => channel.validate({ id }, call)))) return yield* unavailable();
	const dispatch = Effect.fnUntraced(function* () {
		const reply = yield* fromRoam((call) => {
			if (!live()) throw unavailable().cause;
			return entry.source.call(args, call);
		}).pipe(Effect.result);
		if (!live()) return yield* unavailable();
		// Only send a fixed reason, never a remote diagnostic or the rejected body.
		if (reply._tag === "Failure" || toolError(reply.success))
			return yield* fromRoam((call) => channel.fail({ id, reason: "tool" }, call));
		// Chord has already buffered the envelope. Validate it before forwarding any values.
		const values = yield* Effect.try({
			try: () => parseDatadogResponse(reply.success, plan.window, plan.database),
			catch: unavailable,
		}).pipe(Effect.orElseSucceed(() => null));
		yield* fromRoam((call) => {
			if (!live()) throw unavailable().cause;
			return values ? channel.finish({ id, values }, call) : channel.fail({ id, reason: "reply" }, call);
		});
	});
	const withdrawn = (watch: NativeWatchable<unknown>) =>
		valuesOf(watch).pipe(
			Stream.runForEach(() => (live() ? Effect.void : Effect.fail(unavailable()))),
			Effect.andThen(Effect.fail(unavailable())),
		);
	yield* Effect.raceAllFirst([
		dispatch(),
		withdrawn(board.state),
		withdrawn(board.manifest),
		withdrawn(channel.state),
		withdrawn(entry.source.state),
		withdrawn(entry.source.status),
	]);
});

const attempt = Effect.fnUntraced(function* (bridge: Bridge, id: string, entry: Listing | undefined) {
	const { channel, runtime } = bridge;
	const deadline = performance.now() + mcpLimits.timeoutMs;
	const work = fromRoam((call) => {
		if (!entry?.current() || runtime.ending || channel.pending.value !== id) throw unavailable().cause;
		return runtime.host.root(
			(ctx) => runRoam(read(bridge, ctx, entry, id, deadline), ctx),
			withAbortSignal(entry.stop.signal, call),
		);
	});
	// Only a cancellation marker goes back on failure. Never forward a Chord
	// diagnostic, MCP payload or parsing error. A lost answer is not retried.
	yield* work.pipe(
		Effect.timeout(mcpLimits.timeoutMs),
		Effect.catch(() =>
			channel.pending.value === id
				? fromRoam((call) => channel.finish({ id, values: null }, call)).pipe(Effect.ignore)
				: Effect.void,
		),
	);
});

const serve = Effect.gen(function* () {
	const bridge = yield* Worker;
	const { channel } = bridge;
	let entry: Listing | undefined;
	let initial = true;
	const reports = listings(bridge).pipe(
		Stream.zipLatest(valuesOf(channel.missing)),
		Stream.runForEach(([next, missing]) => {
			if (!initial && next === entry && !missing) return Effect.void;
			initial = false;
			if (next !== entry) entry?.stop.abort();
			entry = next;
			const sources = entry?.current() ? [{ id: entry.id, fingerprint: entry.fingerprint }] : [];
			return fromRoam((call) => channel.report({ sources }, call)).pipe(Effect.ignore);
		}),
	);
	// A withdrawn/replaced nonce interrupts its call scope, including the MCP call.
	const approvals = valuesOf(channel.pending).pipe(
		Stream.changes,
		Stream.switchMap((id) => (id === null ? Stream.empty : Stream.fromEffect(attempt(bridge, id, entry)))),
		Stream.runDrain,
	);
	yield* Effect.all([reports, approvals], { concurrency: "unbounded", discard: true }).pipe(
		Effect.ensuring(Effect.sync(() => entry?.stop.abort())),
	);
});

export function serveMcpWorker(host: FacetHost<PiRoamPrincipal>) {
	contribute(host, strataPlugin.id("mcp-worker"), (self) => {
		const runtime = self.registry(WorkerRuntime).value;
		const service = Worker.of({
			runtime,
			channel: self.get(McpChannel, { session: runtime.session }),
			held: self.registry(HeldThings),
		});
		self.onLive((ctx) =>
			runRoam(serve.pipe(Effect.provideService(Worker, service), Effect.mapError(unavailable)), ctx),
		);
	});
}
