// This contribution holds an outbound mailbox on an already running worker. A
// refresh nonce is the only trigger; discovery, registration and review do not read.
import {
	checkValue,
	contribute,
	type Ctx,
	epochNow,
	type FacetHost,
	type NativeWatchable,
	type PiRoamPrincipal,
	type Reference,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { getThingWith, HeldThings } from "@earendil-works/pi-roam/v1/worker/harness";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { fromRoam, refusal, runRoam } from "../../../shared/roam.ts";
import { valuesOf } from "../../../shared/watching.ts";
import { BoardKind, DashboardPanels, type DashboardPlan, type DashboardResult } from "../contract.ts";
import type { Interval } from "../model.ts";
import { strataPlugin } from "../plugin.ts";
import { dashboardSeries } from "./dashboard-adapter.ts";
import { dashboardArgs, dashboardClaimWindow } from "./dashboard-args.ts";
import { catalog, type Entry, type Inventory } from "./dashboard-catalog.ts";
import { DashboardChannel } from "./dashboard-channel.ts";
import { dashboardLimits, validBinding } from "./dashboard-recipe.ts";
import { validateDashboardArgs } from "./dashboard-schema.ts";
import { dashboardToolAllowed } from "./dashboard-tools.ts";
import { datadogTool } from "./datadog-template.ts";

interface Bridge extends Inventory {
	runtime: WorkerRuntime;
	channel: Reference<typeof DashboardChannel>;
}
class Worker extends Context.Service<Worker, Bridge>()("regolith.strata/DashboardWorker") {}
const unavailable = () => refusal("Dashboard unavailable.");
const timeoutMs = 30000;
const toolError = Schema.is(Schema.Struct({ isError: Schema.Literal(true) }));

// Resolve the entire graph before the first external send. Even two tools on
// the same server must match their own exact binding. No panel depends on a reply.
function prepare(
	plan: DashboardPlan,
	window: Interval,
	historicalTo: number | null,
	entries: ReadonlyMap<string, Entry>,
) {
	const { recipe, session, bindings } = plan;
	const now = epochNow();
	const binding = {
		session,
		recipe,
		bindings: bindings.map(({ alias, source, tool, fingerprint }) => ({ alias, source, tool, fingerprint })),
	};
	if (
		!validBinding(binding) ||
		plan.timeoutMs !== timeoutMs ||
		plan.expiresAt <= now ||
		!dashboardClaimWindow(recipe, window, historicalTo, now)
	)
		throw unavailable().cause;
	return recipe.panels.map((panel) => {
		const target = bindings.find((b) => b.alias === panel.source);
		if (
			!target ||
			!dashboardToolAllowed(target.tool) ||
			(panel.query.kind === "datadog") !== (target.tool === datadogTool)
		)
			throw unavailable().cause;
		const entry = entries.get(target.source);
		if (
			!entry?.current() ||
			entry.name !== target.name ||
			entry.report.generation !== target.generation ||
			!entry.report.tools.some((t) => t.name === target.tool && t.fingerprint === target.fingerprint)
		)
			throw unavailable().cause;
		const args = dashboardArgs(panel, window, recipe.filters);
		validateDashboardArgs(entry.inputs[target.tool], args, target.tool);
		return { entry, panel, request: { tool: target.tool, arguments: args } };
	});
}

const read = Effect.fnUntraced(function* (
	bridge: Bridge,
	ctx: Ctx<PiRoamPrincipal>,
	entries: ReadonlyMap<string, Entry>,
	id: string,
	deadline: number,
) {
	const { runtime, channel } = bridge;
	if (ctx.principal?.kind !== "worker" || ctx.principal.session !== runtime.session) return yield* unavailable();
	// A server without the range-aware claim must not be asked to reinterpret a nonce.
	if (!channel.claimCycle) return yield* unavailable();
	const { plan, window, historicalTo } = yield* fromRoam((call) => channel.claimCycle({ id }, call));
	if (plan.session !== runtime.session || plan.id === id) return yield* unavailable();
	const calls = yield* Effect.try({ try: () => prepare(plan, window, historicalTo, entries), catch: unavailable });
	const sources = [...new Set(calls.map((c) => c.entry))];
	const board = yield* fromRoam(() => getThingWith(BoardKind, plan.board, "edit", ctx));
	const live = () =>
		!runtime.ending &&
		epochNow() < plan.expiresAt &&
		performance.now() < deadline &&
		channel.state.value.kind === "live" &&
		channel.pending.value === id &&
		board.state.value.kind === "live" &&
		board.granted.has("edit") &&
		board.manifest.value.revision === plan.base &&
		sources.every((s) => s.current());
	const stop = AbortSignal.any(sources.map((s) => s.stop.signal));
	const fail = (reason: "tool" | "reply" | "empty") => fromRoam((call) => channel.fail({ id, reason }, call));
	const dispatch = Effect.fnUntraced(function* () {
		const values: DashboardResult["panels"] = [];
		let totalSeries = 0,
			totalSamples = 0;
		// At most one call in flight. Check the entire grant for each panel, including
		// all the sources already used. Hand no partial results to the channel.
		for (const [index, { panel, entry, request }] of calls.entries()) {
			if (!live() || !(yield* fromRoam((call) => channel.validate({ id, index }, call))))
				return yield* unavailable();
			const reply = yield* fromRoam((call) => {
				if (!live()) throw unavailable().cause;
				return entry.source.call(request, withAbortSignal(stop, call));
			}).pipe(Effect.result);
			if (!live()) return yield* unavailable();
			if (reply._tag === "Failure" || toolError(reply.success)) return yield* fail("tool");
			// Pi has buffered the reply. The adapter checks its whole byte budget and
			// projects it to typed samples; errors and remote diagnostics never cross.
			const series = yield* Effect.try({
				try: () => dashboardSeries(reply.success, panel, window, plan.recipe.filters),
				catch: unavailable,
			}).pipe(Effect.orElseSucceed(() => null));
			if (!series) return yield* fail("reply");
			totalSeries += series.length;
			for (const line of series) totalSamples += line.samples.length;
			if (totalSeries > dashboardLimits.series || totalSamples > dashboardLimits.samples)
				return yield* fail("reply");

			values.push({ id: panel.id, series });
		}
		if (checkValue(DashboardPanels, values) !== undefined) return yield* fail("reply");
		if (!values.some(({ series }) => series.some((line) => line.samples.some((point) => point.value !== null))))
			return yield* fail("empty");
		yield* fromRoam((call) => {
			if (!live()) throw unavailable().cause;
			return channel.finish({ id, values }, withAbortSignal(stop, call));
		});
	});
	const withdrawn = (watch: NativeWatchable<unknown>) =>
		valuesOf(watch).pipe(
			Stream.runForEach(() => (live() ? Effect.void : Effect.fail(unavailable()))),
			Effect.andThen(Effect.fail(unavailable())),
		);
	const watches = [
		board.state,
		board.manifest,
		channel.state,
		...sources.flatMap(({ source }) => [source.state, source.status]),
	];
	yield* Effect.raceAllFirst([dispatch(), ...watches.map(withdrawn)]).pipe(
		Effect.timeout(Math.max(1, plan.expiresAt - epochNow())),
		Effect.mapError(unavailable),
	);
});

const attempt = Effect.fnUntraced(function* (bridge: Bridge, entries: ReadonlyMap<string, Entry>, id: string) {
	const { runtime, channel } = bridge;
	const deadline = performance.now() + timeoutMs;
	yield* fromRoam((call) => {
		if (runtime.ending || channel.pending.value !== id) throw unavailable().cause;
		return runtime.host.root((ctx) => runRoam(read(bridge, ctx, entries, id, deadline), ctx), call);
	}).pipe(
		Effect.timeout(timeoutMs),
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
	const inventory = catalog(bridge);
	const reports = inventory.reports.pipe(
		Stream.zipLatest(valuesOf(channel.missing)),
		Stream.changesWith(([previous], [next, missing]) => previous === next && !missing),
		Stream.runForEach(([sources]) => fromRoam((call) => channel.report({ sources }, call)).pipe(Effect.ignore)),
	);
	// Clearing a nonce interrupts its whole scope; never schedule our own refresh.
	const approvals = valuesOf(channel.pending).pipe(
		Stream.changes,
		Stream.switchMap((id) =>
			id === null ? Stream.empty : Stream.fromEffect(attempt(bridge, inventory.entries, id)),
		),
		Stream.runDrain,
	);
	yield* Effect.all([reports, approvals], { concurrency: "unbounded", discard: true }).pipe(
		Effect.ensuring(Effect.sync(inventory.clear)),
	);
});
export function serveDashboardWorker(host: FacetHost<PiRoamPrincipal>) {
	contribute(host, strataPlugin.id("dashboard-worker"), (self) => {
		const runtime = self.registry(WorkerRuntime).value;
		const { session } = runtime;
		const service = Worker.of({
			runtime,
			session,
			held: self.registry(HeldThings),
			channel: self.get(DashboardChannel, { session }),
		});
		self.onLive((ctx) =>
			runRoam(serve.pipe(Effect.provideService(Worker, service), Effect.mapError(unavailable)), ctx),
		);
	});
}
