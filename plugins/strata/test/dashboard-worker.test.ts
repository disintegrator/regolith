// Real page links, worker facet and two loopback MCP things: the private approval crosses all three.
// The harness supplies a faux model but receives no conversation, prompt or model call.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as context,
	type Context,
	type Reference,
	type ThingId,
	isChordError,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { McpServerKind, type McpServerId } from "@earendil-works/pi-roam/v1/mcp";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	owner,
	person,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	type TestServer,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { BoardKind, type BoardId, type DashboardResult } from "../contract.ts";
import { DashboardChannel } from "../source/dashboard-channel.ts";
import type { DashboardBinding, DashboardRecipe } from "../source/dashboard-recipe.ts";
import { tool as metricTool } from "./mcp-fixture.ts";
import { endpoint, recipe, groupedQuery, groupedReply } from "./dashboard-worker-fixture.ts";

const repository = await pluginRepository("strata");
const clock = join(repository, "clock");
const setTime = (ms: number) => writeFile(clock, String(ms));
const order: string[] = [];
type Client = Awaited<ReturnType<TestServer["client"]>>;
type Board = Reference<typeof BoardKind.contract>;
type Endpoint = Awaited<ReturnType<typeof endpoint>>;
let server: TestServer;
let worker: TestHarness;
let ann: PagePerson;
let page: Client;
let other: Client;
let board: BoardId;
let left: Endpoint;
let right: Endpoint;
let first: McpServerId;
let second: McpServerId;
let start: number;

before(async () => {
	await setTime(Date.now());
	await writeFile(
		join(repository, "plugins/strata/server.ts"),
		`import { dashboardServer } from "./test/dashboard-worker-entry.ts";\nexport default dashboardServer(${JSON.stringify(clock)});\n`,
	);
	left = await endpoint("left", order);
	right = await endpoint("right", order);
	server = await testServer({ plugins: [repository, TEST_MODEL_PROVIDER], recording: "none" }, context);
	worker = await testHarness(
		server,
		{ plugins: [repository, builtInPlugin("mentions"), builtInPlugin("mcp")] },
		context,
	);
	const workspace = worker.workspace;
	ann = await person(server, { name: "Ann", in: [workspace] }, context);
	page = await server.client(ann, context);
	other = await server.client(await person(server, { name: "Lee", in: [workspace] }, context), context);
	board = await makeBoard();
	await onBoard(async (ref, ctx) => {
		assert.deepEqual(await ref.dashboardSources!({}, ctx), []);
		assert.deepEqual(await ref.mcpSources!({}, ctx), []);
	});
	const by = { kind: "person", person: (await owner(server, context)).person } as const;
	await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const add = async ({ alias, url }: Endpoint) =>
			(
				await makeThing(
					things,
					McpServerKind,
					{ workspace, by, name: `Fixture ${alias}`, input: { transport: { kind: "http", url } } },
					ctx,
				)
			).thing;
		first = await add(left);
		second = await add(right);
	}, context);
});
after(async () => {
	try {
		await worker?.close(context);
	} finally {
		try {
			await server?.close(context);
		} finally {
			await Promise.all([left?.close(), right?.close()]);
		}
	}
});
beforeEach(async () => {
	// The real worker uses wall time to reject future windows. Leave room to advance one full minute.
	start = Math.floor(Date.now() / 60_000) * 60_000 - 60_000;
	await setTime(start);
	order.length = left.calls.length = right.calls.length = 0;
	board = await makeBoard();
});
async function makeBoard() {
	return server.host.root(
		async (ctx) =>
			(
				await makeThing(
					await ctx.get(Things, {}),
					BoardKind,
					{
						workspace: worker.workspace,
						by: { kind: "person", person: ann.person },
						name: "Trial",
						input: {},
					},
					ctx,
				)
			).thing,
		context,
	);
}
function onBoard<A>(run: (ref: Board, ctx: Context) => Promise<A>, client = page) {
	return client.root(
		async (ctx) => run(await ctx.get(BoardKind.contract, { thing: board, workspace: worker.workspace }), ctx),
		context,
	);
}
async function discover(ref: Board, ctx: Context, recipeToSave = recipe): Promise<DashboardBinding> {
	const deadline = AbortSignal.timeout(2000);
	while (!deadline.aborted) {
		const sources = await ref.dashboardSources!({}, ctx);
		if (sources.length === 2) {
			assert.deepEqual(sources.map((s) => s.id).sort(), [first, second].sort());
			const bindings = [];
			for (const [source, { behavior, alias }] of [
				[first, left],
				[second, right],
			] as const) {
				const { name } = behavior.tool;
				const tools = await ref.dashboardTools!({ source }, ctx);
				const tool = tools.find((t) => t.name === name);
				if (!tool) break;
				bindings.push({ source, alias, tool: name, fingerprint: tool.fingerprint });
			}
			if (bindings.length === 2) return { session: worker.session, recipe: recipeToSave, bindings };
		}
		await delay(10);
	}
	assert.fail("waiting for two session-held tool listings");
}
async function register(ref: Board, ctx: Context, binding: DashboardBinding) {
	await ref.saveDashboard!({ base: 1, binding, trustReadOnly: true }, ctx);
	return ref.prepareDashboard!({ base: 1, binding }, ctx);
}
async function authorize(ref: Board, ctx: Context, refresh: DashboardRecipe["refresh"] = 60) {
	const binding = await discover(ref, ctx, { ...recipe, refresh });
	const plan = await register(ref, ctx, binding);
	const grant = await ref.approveDashboard!({ plan }, ctx);
	assert.deepEqual(grant, { id: plan.id });
	return grant;
}
function checkCycle(result: DashboardResult, to: number, index: number) {
	const from = to - 900_000;
	assert.deepEqual(result.window, { from, to });
	assert.deepEqual(
		result.panels.map((p) => p.id),
		recipe.panels.map((p) => p.id),
	);
	for (const [p, local] of [left, right].entries()) {
		assert.deepEqual(local.calls[index], {
			name: local.name,
			arguments: { start: from, end: to, sample: `${local.alias}:demo` },
		});
		const series = result.panels[p]!.series;
		assert.equal(series.length, 2);
		for (const [j, label] of ["north", "south"].entries()) {
			const row = series.find((s) => s.label.includes(label));
			assert.ok(row, `group ${label} in panel ${p}`);
			assert.deepEqual(
				row.samples,
				Array.from({ length: 15 }, (_, i) => ({ at: from + i * 60000, value: p * 100 + j * 20 + i })),
			);
		}
	}
	assert.doesNotMatch(JSON.stringify(result), /private diagnostic|read_metrics|read_counts/);
}

it("requires separate private registration and exact approval, without an operator selector", async () => {
	await onBoard(async (ref, ctx) => {
		const initial = ref.manifest!.value;
		const binding = await discover(ref, ctx);
		assert.equal(await ref.loadDashboard!({}, ctx), null);
		await assert.rejects(ref.prepareDashboard!({ base: 1, binding }, ctx));
		await assert.rejects(ref.saveDashboard!({ base: 1, binding, trustReadOnly: false }, ctx));
		assert.equal(await ref.loadDashboard!({}, ctx), null);
		const plan = await register(ref, ctx, binding);
		assert.deepEqual(plan.recipe, recipe);
		assert.deepEqual(
			plan.bindings.map(({ alias, source, tool, fingerprint }) => ({ alias, source, tool, fingerprint })),
			binding.bindings,
		);
		assert.deepEqual(await ref.loadDashboard!({}, ctx), binding);
		await onBoard(async (peer, call) => {
			assert.equal(await peer.loadDashboard!({}, call), null);
			await assert.rejects(peer.prepareDashboard!({ base: 1, binding }, call));
			await assert.rejects(peer.approveDashboard!({ plan }, call));
		}, other);
		const edited = { ...recipe, filters: [{ ...recipe.filters[0]!, value: "changed" }] };
		await assert.rejects(ref.prepareDashboard!({ base: 1, binding: { ...binding, recipe: edited } }, ctx));
		await assert.rejects(ref.approveDashboard!({ plan: { ...plan, recipe: edited } }, ctx));
		assert.deepEqual(ref.manifest!.value, initial);
	});
	await onBoard(async (ref, ctx) => {
		const saved = await ref.loadDashboard!({}, ctx);
		assert.ok(saved);
		const plan = await ref.prepareDashboard!({ base: 1, binding: saved }, ctx);
		const grant = await ref.approveDashboard!({ plan }, ctx);
		await assert.rejects(ref.approveDashboard!({ plan }, ctx));
		await onBoard(async (peer, call) => {
			await assert.rejects(peer.refreshDashboard!(grant, call));
			await peer.removeDashboard!({}, call);
		}, other);
		assert.deepEqual(await ref.loadDashboard!({}, ctx), saved);
		await onBoard(
			async (tab, call) => {
				assert.deepEqual(await tab.loadDashboard!({}, call), saved);
				await assert.rejects(tab.refreshDashboard!(grant, call));
			},
			await server.client(ann, context),
		);
		assert.equal(await ref.dashboardCurrent!(grant, ctx), true);
		await ref.removeDashboard!({}, ctx);
		assert.equal(await ref.loadDashboard!({}, ctx), null);
		await assert.rejects(ref.refreshDashboard!(grant, ctx));
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("preflights the second panel’s arguments before sending the first call", async () => {
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		const rightPanel = binding.recipe.panels[1]!;
		assert.ok(rightPanel.query.kind === "json");
		const mismatched = {
			...rightPanel,
			query: { ...rightPanel.query, args: JSON.stringify({ start: "${from}", end: "${to}", sample: 1 }) },
		};
		const invalid = { ...binding, recipe: { ...recipe, panels: [recipe.panels[0]!, mismatched] } };
		const plan = await register(ref, ctx, invalid);
		const grant = await ref.approveDashboard!({ plan }, ctx);
		await assert.rejects(ref.refreshDashboard!(grant, ctx));
		assert.deepEqual([left.calls, right.calls], [[], []]);
	});
});

for (const refresh of [0, 60, 300] as const) {
	it(`executes both sources in order once per shared window (${refresh === 0 ? "manual" : `${refresh}s refresh`}) and never publishes results`, async () => {
		const initial = await onBoard(async (ref, ctx) => {
			const before = ref.manifest!.value;
			const grant = await authorize(ref, ctx, refresh);
			assert.deepEqual([left.calls, right.calls], [[], []]);
			const run = () => ref.refreshDashboard!(grant, ctx);
			const attempts = await Promise.allSettled([run(), run()]);
			const delivered = attempts.filter((r) => r.status === "fulfilled");
			assert.equal(delivered.length, 1, JSON.stringify(attempts));
			checkCycle(delivered[0]!.value, start, 0);
			await setTime(start + 59_999);
			await assert.rejects(run());
			assert.deepEqual(order, ["left", "right"]);
			await setTime(start + 60_000);
			if (refresh === 60) checkCycle(await run(), start + 60_000, 1);
			else await assert.rejects(run());
			assert.equal(await ref.dashboardCurrent!(grant, ctx), true);
			await assert.rejects(ref.freeze!({ id: grant.id, request: "private" }, ctx));
			assert.equal(await ref.capture!({ capture: grant.id }, ctx), null);
			await ref.revokeDashboard!(grant, ctx);
			assert.equal(await ref.dashboardCurrent!(grant, ctx), false);
			await assert.rejects(run());
			return before;
		});
		assert.deepEqual(order, refresh === 60 ? ["left", "right", "left", "right"] : ["left", "right"]);
		await onBoard(async (ref, ctx) => {
			assert.deepEqual(ref.manifest!.value, initial);
			assert.deepEqual(await ref.loadDashboard!({}, ctx), await discover(ref, ctx, { ...recipe, refresh }));
		});
		await onBoard(async (ref, ctx) => {
			assert.deepEqual(ref.manifest!.value, initial);
			assert.equal(await ref.loadDashboard!({}, ctx), null);
		}, other);
		assert.equal(worker.sections().size, 0);
	});
}

it("keeps a paused dashboard inspectable but rejects further reads even at cadence", async () => {
	await onBoard(async (ref, ctx) => {
		const grant = await authorize(ref, ctx);
		checkCycle(await ref.refreshDashboard!(grant, ctx), start, 0);
		await ref.pauseDashboard!(grant, ctx);
		await setTime(start + 60_000);
		assert.equal(await ref.dashboardCurrent!(grant, ctx), true);
		await assert.rejects(ref.refreshDashboard!(grant, ctx));
		assert.equal(await ref.dashboardCurrent!(grant, ctx), true);
		assert.deepEqual(order, ["left", "right"]);
		await ref.revokeDashboard!(grant, ctx);
	});
});

it("reacquiring the same board on the same page restores registration, not approval", async () => {
	const holds = server.host.references(BoardKind.contract);
	const grant = await onBoard(async (ref, ctx) => {
		const approved = await authorize(ref, ctx);
		assert.equal(await ref.dashboardCurrent!(approved, ctx), true);
		return approved;
	});
	await until(
		holds,
		(rows) => !rows.some((row) => row.params.thing === board && row.principal?.kind === "person"),
		within("release of this page's board hold", context),
	);
	await onBoard(async (ref, ctx) => {
		assert.ok(await ref.loadDashboard!({}, ctx));
		assert.equal(await ref.dashboardCurrent!(grant, ctx), false);
		await assert.rejects(ref.refreshDashboard!(grant, ctx));
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("rejects expired, revised and replaced approvals before the first dispatch", async () => {
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		const plan = await register(ref, ctx, binding);
		await setTime(plan.expiresAt + 1);
		await assert.rejects(ref.approveDashboard!({ plan }, ctx));
		await setTime(start);
		const grant = await authorize(ref, ctx);
		await setTime(start + 3600_001);
		await assert.rejects(ref.refreshDashboard!(grant, ctx));
		await setTime(start);
		const replaced = await authorize(ref, ctx);
		await onBoard(
			async (tab, call) => {
				await tab.saveDashboard!(
					{ base: 1, trustReadOnly: true, binding: { ...binding, recipe: { ...recipe, title: "Changed" } } },
					call,
				);
			},
			await server.client(ann, context),
		);
		await assert.rejects(ref.refreshDashboard!(replaced, ctx));
		const stale = await authorize(ref, ctx);
		assert.ok((await ref.revise!({ base: 1, definition: ref.manifest!.value.definition }, ctx)).applied);
		await assert.rejects(ref.refreshDashboard!(stale, ctx));
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

function emptyPanel(series: boolean) {
	return {
		content: [],
		structuredContent: { rows: series ? [{ label: "absent", v: null, t: start - 900_000 }] : [] },
	};
}
for (const series of [false, true]) {
	it(`accepts ${series ? "an all-null group" : "an empty panel"} alongside another source without inventing values`, async () => {
		const { reply } = left.behavior;
		try {
			left.behavior.reply = async () => emptyPanel(series);
			await onBoard(async (ref, ctx) => {
				const grant = await authorize(ref, ctx);
				const { panels } = await ref.refreshDashboard!(grant, ctx);
				const samples = panels[0]!.series.flatMap((s) => s.samples.map((p) => p.value));
				assert.deepEqual(samples, series ? Array.from({ length: 15 }, () => null) : []);
				assert.equal(panels[1]!.series.length, 2);
				await ref.revokeDashboard!(grant, ctx);
			});
		} finally {
			left.behavior.reply = reply;
		}
	});
}

for (const [failure, key] of [
	["tool", "dashboardTool"],
	["reply", "dashboardReply"],
	["empty", "dashboardEmpty"],
] as const) {
	it(`fails closed on ${failure} errors without exposing diagnostics or replaying a partial cycle`, async () => {
		const local = failure === "tool" ? left : right;
		const { reply } = local.behavior;
		const firstReply = left.behavior.reply;
		try {
			if (failure === "empty") {
				left.behavior.reply = async () => emptyPanel(true);
				right.behavior.reply = async () => emptyPanel(false);
			} else
				local.behavior.reply = async () => ({
					isError: failure === "tool",
					content: [{ type: "text", text: "private fixture diagnostic" }],
				});
			await onBoard(async (ref, ctx) => {
				const grant = await authorize(ref, ctx);
				const initial = ref.manifest!.value;
				await assert.rejects(ref.refreshDashboard!(grant, ctx), (error: unknown) => {
					assert.ok(isChordError(error));
					assert.deepEqual(error.details, {
						message: {
							namespace: "regolith.strata",
							key,
							params: [],
						},
					});
					assert.doesNotMatch(String(error), /private fixture diagnostic/);
					return true;
				});
				assert.deepEqual(ref.manifest!.value, initial);
				await setTime(start + 60_000);
				await assert.rejects(ref.refreshDashboard!(grant, ctx));
			});
			assert.equal(left.calls.length, 1);
			assert.equal(right.calls.length, failure === "tool" ? 0 : 1);
		} finally {
			local.behavior.reply = reply;
			left.behavior.reply = firstReply;
		}
	});
}
async function role(thing: ThingId, agent: boolean, level: "editor" | "viewer" | "none") {
	const by = { kind: "manual" } as const;
	const party = agent
		? ({ kind: "agent", session: worker.session } as const)
		: ({ kind: "person", person: ann.person } as const);
	await (
		await thingsStore(server.host, context)
	).setRole({ thing, workspace: worker.workspace, party, role: level, source: by, by }, context);
}
for (const cause of ["revoke", "cancel", "pause", "worker use", "person configure", "person edit"] as const) {
	it(`withdraws the complete cycle on ${cause}, including loss of access to the other server`, async () => {
		// Re-check even a completed panel's permissions before delivery, and not-yet-called panels before dispatch.
		const held = cause === "person configure" ? right : left;
		const target = cause === "person edit" ? board : held === left ? second : first;
		const workerAccess = cause === "worker use";
		const roleChange = workerAccess || cause === "person edit" || cause === "person configure";
		const { reply } = held.behavior;
		try {
			await onBoard(async (ref, ctx) => {
				const grant = await authorize(ref, ctx);
				const stop = new AbortController();
				const entered = Promise.withResolvers<{ cancelled: Promise<void> }>();
				const release = Promise.withResolvers<void>();
				held.behavior.reply = async (cancelled) => {
					entered.resolve({ cancelled });
					await Promise.race([release.promise, delay(2500, undefined, { ref: false })]);
					return reply(cancelled);
				};
				const result = Promise.allSettled([ref.refreshDashboard!(grant, withAbortSignal(stop.signal, ctx))]);
				try {
					const request = await Promise.race([
						entered.promise,
						delay(1800, null, { ref: false }),
						result.then(() => null),
					]);
					assert.ok(request, `waiting for ${held.alias} invocation`);
					if (cause === "cancel") stop.abort();
					else if (cause === "pause") await ref.pauseDashboard!(grant, ctx);
					else if (cause === "revoke") await ref.revokeDashboard!(grant, ctx);
					else await role(target, workerAccess, workerAccess ? "none" : "viewer");
					if (!roleChange)
						assert.equal(
							await Promise.race([request.cancelled, delay(1800, true, { ref: false })]),
							undefined,
							"MCP cancellation for the active request ID",
						);
				} finally {
					release.resolve();
				}
				const [outcome] = await result;
				assert.equal(outcome.status, "rejected");
				if (cause === "person edit")
					await until(ref.state, () => !ref.refreshDashboard, within("loss of board edit", ctx));
				else await assert.rejects(ref.refreshDashboard!(grant, ctx));
			});
			await worker.host.root(async (ctx) => {
				const channel = await ctx.get(DashboardChannel, { session: worker.session });
				await until(channel.pending, (id) => id === null, within("worker clears pending cycle", ctx));
			}, context);
			assert.equal(left.calls.length, 1);
			assert.equal(right.calls.length, held === left ? 0 : 1);
		} finally {
			held.behavior.reply = reply;
			if (roleChange) await role(target, workerAccess, "editor");
		}
	});
}

it("combines grouped JSON and Datadog panels in order on one approved minute grid", async () => {
	await page.root(async (call) => {
		const mcp = await call.get(McpServerKind.contract, { workspace: worker.workspace, thing: second });
		const { tool, reply } = right.behavior;
		const from = start - 900_000;
		try {
			right.behavior.tool = metricTool;
			right.behavior.reply = async () => {
				order.push(right.alias);
				return groupedReply(from);
			};
			await mcp.reconnect!(call);
			await onBoard(async (ref, ctx) => {
				const binding = await discover(ref, ctx, {
					...recipe,
					refresh: 0,
					panels: [recipe.panels[0]!, { ...recipe.panels[1]!, query: { kind: "datadog", query: groupedQuery } }],
				});
				assert.deepEqual(await ref.mcpSources!({}, ctx), []);
				const plan = await register(ref, ctx, binding);
				const grant = await ref.approveDashboard!({ plan }, ctx);
				assert.deepEqual([left.calls, right.calls], [[], []]);
				const result = await ref.refreshDashboard!(grant, ctx);
				assert.deepEqual(order, ["left", "right"]);
				assert.deepEqual(result.window, { from, to: start });
				assert.deepEqual(left.calls, [
					{ name: left.name, arguments: { start: from, end: start, sample: "left:demo" } },
				]);
				assert.equal(right.calls.length, 1);
				assert.partialDeepStrictEqual(right.calls[0], {
					name: metricTool.name,
					arguments: {
						queries: ["sum:synthetic{place:demo} by {site}.weighted()"],
						from: new Date(from).toISOString(),
						to: new Date(start).toISOString(),
						interval: 60_000,
					},
				});
				assert.deepEqual(
					result.panels.map((p) => [p.id, p.series.map((s) => s.label)]),
					[
						["panel-left", ["north", "south"]],
						["panel-right", ["site:east", "site:west"]],
					],
				);
				const timestamps = Array.from({ length: 15 }, (_, i) => from + i * 60_000);
				for (const series of result.panels.flatMap((p) => p.series))
					assert.deepEqual(
						series.samples.map((p) => p.at),
						timestamps,
					);
				const gaps = Array.from({ length: 12 }, () => null);
				assert.deepEqual(
					result.panels[1]!.series.map((s) => s.samples.map((p) => p.value)),
					[
						[3, null, 0, ...gaps],
						[0, 7, 1, ...gaps],
					],
				);
				assert.doesNotMatch(JSON.stringify(result), /METADATA|JSON_DATA|metrics_explorer_url|diagnostic/);
				await ref.revokeDashboard!(grant, ctx);
			});
		} finally {
			right.behavior.tool = tool;
			right.behavior.reply = reply;
			await mcp.reconnect!(call);
		}
	}, context);
});

it("invalidates all panels on second-source schema drift before calling either tool", async () => {
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		const plan = await register(ref, ctx, binding);
		const grant = await ref.approveDashboard!({ plan }, ctx);
		await page.root(async (call) => {
			const mcp = await call.get(McpServerKind.contract, { workspace: worker.workspace, thing: second });
			const { tool } = right.behavior;
			try {
				right.behavior.tool = { ...tool, inputSchema: { ...tool.inputSchema, required: ["start", "end"] } };
				await mcp.reconnect!(call);
				const deadline = AbortSignal.timeout(1800);
				while (!deadline.aborted && (await ref.dashboardCurrent!(grant, ctx))) await delay(10);
				assert.equal(await ref.dashboardCurrent!(grant, ctx), false, "stale generation is withdrawn");
				const changed = await discover(ref, ctx);
				assert.notEqual(changed.bindings[1]!.fingerprint, binding.bindings[1]!.fingerprint);
				await assert.rejects(ref.refreshDashboard!(grant, ctx));
				await assert.rejects(ref.prepareDashboard!({ base: 1, binding }, ctx));
			} finally {
				right.behavior.tool = tool;
				await mcp.reconnect!(call);
			}
		}, context);
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("does not wake an offline session, replay a saved binding or start a model turn", async () => {
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		const plan = await register(ref, ctx, binding);
		const grant = await ref.approveDashboard!({ plan }, ctx);
		assert.equal(worker.sections().size, 0);
		await worker.close(within("the dashboard worker stops", context));
		await assert.rejects(ref.refreshDashboard!(grant, ctx));
		await assert.rejects(ref.prepareDashboard!({ base: 1, binding }, ctx));
		assert.deepEqual(await ref.dashboardSources!({}, ctx), []);
		assert.deepEqual([left.calls, right.calls], [[], []]);
	});
});
