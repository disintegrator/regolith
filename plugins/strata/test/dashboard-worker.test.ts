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
	ids,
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
import { BoardKind, BoardKindV8, type BoardId, type DashboardResult } from "../contract.ts";
import { DashboardChannel } from "../source/dashboard-channel.ts";
import { dashboardViews } from "../source/dashboard-views.ts";
import type { DashboardBinding, DashboardRecipe } from "../source/dashboard-recipe.ts";
import { tool as metricTool } from "./mcp-fixture.ts";
import { jsEngine } from "../engine-core.ts";
import { channels, columns, path, plotCursor, scale } from "../plot.ts";
import {
	endpoint,
	recipe,
	historyRecipe,
	mappedReply,
	presentation,
	groupedQuery,
	groupedReply,
	largeRecipe,
	largeReply,
	scope,
	widths,
} from "./dashboard-worker-fixture.ts";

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

// Proposals cross the actual worker/page boundary. The tool wrapper is tested separately.
function onWorker<A>(run: (ref: Board, ctx: Context) => Promise<A>, sender = worker) {
	return sender.host.root(
		async (ctx) => run(await ctx.get(BoardKind.contract, { thing: board, workspace: worker.workspace }), ctx),
		context,
	);
}
function offer(draft: DashboardRecipe = recipe, base = 1) {
	return onWorker((ref, ctx) => ref.proposeDashboard!({ person: ann.person, base, recipe: draft }, ctx));
}

it("delivers a private worker proposal but requires separate registration and approval before both reads", async () => {
	await onBoard(async (ref, ctx) => {
		const initial = ref.manifest!.value;
		assert.equal(await ref.dashboardProposal!({}, ctx), null);
		assert.equal(await offer(), null);
		const proposal = await ref.dashboardProposal!({}, ctx);
		assert.ok(proposal);
		assert.partialDeepStrictEqual(proposal, {
			board,
			base: 1,
			session: worker.session,
			recipe,
			expiresAt: start + 7 * 86_400_000,
		});
		assert.equal(await ref.loadDashboard!({}, ctx), null);
		await onBoard(async (peer, call) => {
			assert.equal(await peer.dashboardProposal!({}, call), null);
			assert.equal(await peer.loadDashboard!({}, call), null);
			await peer.dismissDashboardProposal!({ id: proposal.id }, call);
			assert.deepEqual(peer.manifest!.value, initial);
		}, other);
		assert.deepEqual(await ref.dashboardProposal!({}, ctx), proposal);
		const binding = await discover(ref, ctx, proposal.recipe);
		await assert.rejects(ref.prepareDashboard!({ base: 1, binding }, ctx));
		await assert.rejects(ref.refreshDashboard!({ id: proposal.id }, ctx));
		const accept = { id: proposal.id, base: 1, binding, trustReadOnly: true };
		await assert.rejects(ref.registerDashboardProposal!({ ...accept, trustReadOnly: false }, ctx));
		await onBoard(async (peer, call) => {
			await assert.rejects(peer.registerDashboardProposal!(accept, call));
			assert.equal(await peer.loadDashboard!({}, call), null);
		}, other);
		assert.equal(await ref.loadDashboard!({}, ctx), null);
		await ref.registerDashboardProposal!(accept, ctx);
		assert.equal(await ref.dashboardProposal!({}, ctx), null);
		assert.deepEqual(await ref.loadDashboard!({}, ctx), binding);
		await assert.rejects(ref.registerDashboardProposal!(accept, ctx));
		const plan = await ref.prepareDashboard!({ base: 1, binding }, ctx);
		const grant = await ref.approveDashboard!({ plan }, ctx);
		assert.deepEqual([left.calls, right.calls], [[], []]);
		checkCycle(await ref.refreshDashboard!(grant, ctx), start, 0);
		assert.deepEqual(order, ["left", "right"]);
		await ref.revokeDashboard!(grant, ctx);
		assert.deepEqual(ref.manifest!.value, initial);
	});
	assert.equal(worker.sections().size, 0);
});

it("uses the session hold for an inherited board while the same page also holds its home", async () => {
	// The harness session is directly under Pi. Put the board on that parent, not in the session.
	const home = (await thingsStore(server.host, context)).pi;
	const editor = await owner(server, context);
	const client = await server.client(editor, context);
	board = await server.host.root(
		async (ctx) =>
			(
				await makeThing(
					await ctx.get(Things, {}),
					BoardKind,
					{
						workspace: home,
						by: { kind: "person", person: editor.person },
						name: "Inherited trial",
						input: {},
					},
					ctx,
				)
			).thing,
		context,
	);
	// Inherited boards are not editable by a worker without the explicit session grant.
	await role(board, true, "editor");
	await client.root(async (ctx) => {
		const parent = await ctx.get(BoardKind.contract, { workspace: home, thing: board });
		const initial = parent.manifest!.value;
		assert.equal(await parent.dashboardSession!({}, ctx), null);
		await onWorker((ref, call) => ref.proposeDashboard!({ base: 1, person: editor.person, recipe }, call));
		assert.equal(await parent.dashboardSession!({}, ctx), worker.session);
		assert.equal(await parent.dashboardProposalSession!({}, ctx), worker.session);
		assert.equal(await parent.dashboardProposal!({}, ctx), null);
		assert.deepEqual(await parent.dashboardSources!({}, ctx), []);
		const inherited = await ctx.get(BoardKind.contract, { workspace: worker.workspace, thing: board });
		const proposal = await inherited.dashboardProposal!({}, ctx);
		assert.ok(proposal);
		assert.equal(proposal.home, home);
		assert.equal(proposal.session, worker.session);
		const binding = await discover(inherited, ctx, proposal.recipe);
		const tab = await server.client(editor, context);
		await tab.root(async (call) => {
			const watcher = await call.get(BoardKind.contract, { workspace: home, thing: board });
			const poll = async () => {
				for (let i = 0; i < 4; i++) {
					const target = await watcher.dashboardSession!({}, call);
					assert.ok(target === worker.session || target === null);
				}
			};
			await Promise.all([
				inherited.registerDashboardProposal!({ id: proposal.id, base: 1, binding, trustReadOnly: true }, ctx),
				poll(),
			]);
		}, context);
		assert.equal(await parent.dashboardProposalSession!({}, ctx), null);
		assert.equal(await parent.dashboardSession!({}, ctx), worker.session);
		assert.deepEqual(await inherited.loadDashboard!({}, ctx), binding);
		await assert.rejects(parent.setDashboardAuto!({ base: 1, binding, enabled: true }, ctx));
		assert.equal(await inherited.dashboardAuto!({ base: 1 }, ctx), false);
		const plan = await inherited.prepareDashboard!({ base: 1, binding }, ctx);
		assert.equal(plan.home, home);
		const grant = await inherited.approveDashboard!({ plan }, ctx);
		await assert.rejects(parent.refreshDashboard!(grant, ctx));
		assert.deepEqual([left.calls, right.calls], [[], []]);
		checkCycle(await inherited.refreshDashboard!(grant, ctx), start, 0);
		await inherited.revokeDashboard!(grant, ctx);
		assert.deepEqual(parent.manifest!.value, initial);
		await role(board, true, "viewer");
		assert.equal(await parent.dashboardSession!({}, ctx), null);
		await role(board, true, "editor");
		assert.equal(await parent.dashboardSession!({}, ctx), worker.session);
		await inherited.removeDashboard!({}, ctx);
		assert.equal(await parent.dashboardSession!({}, ctx), null);
	}, context);
	assert.deepEqual(order, ["left", "right"]);
});

it("never overwrites a registration saved by another tab during proposal review", async () => {
	await onBoard(async (ref, ctx) => {
		await offer();
		const proposal = await ref.dashboardProposal!({}, ctx);
		assert.ok(proposal);
		const binding = await discover(ref, ctx);
		const saved = { ...binding, recipe: { ...recipe, title: "Other tab's private setup" } };
		await onBoard(
			async (tab, call) => {
				await tab.saveDashboard!({ base: 1, binding: saved, trustReadOnly: true }, call);
			},
			await server.client(ann, context),
		);
		const accept = { id: proposal.id, base: 1, binding, trustReadOnly: true };
		await assert.rejects(ref.registerDashboardProposal!(accept, ctx));
		assert.equal(await ref.dashboardProposal!({}, ctx), null);
		assert.equal(await offer(), null);
		assert.equal(await ref.dashboardProposal!({}, ctx), null);
		assert.deepEqual(await ref.loadDashboard!({}, ctx), saved);
		await ref.removeDashboard!({}, ctx);
		assert.equal(await ref.dashboardProposal!({}, ctx), null);
		await assert.rejects(ref.registerDashboardProposal!(accept, ctx));
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("replaces only the pending offer, ignores stale dismissal and expires the replacement", async () => {
	await onBoard(async (ref, ctx) => {
		const pending = () => ref.dashboardProposal!({}, ctx);
		await offer();
		const old = await pending();
		assert.ok(old);
		await offer({ ...recipe, title: "Replacement" });
		const latest = await pending();
		assert.ok(latest);
		assert.notEqual(latest.id, old.id);
		assert.equal(latest.recipe.title, "Replacement");
		const binding = await discover(ref, ctx);
		const accept = (id: string) => ref.registerDashboardProposal!({ id, base: 1, binding, trustReadOnly: true }, ctx);
		await assert.rejects(accept(old.id));
		await ref.dismissDashboardProposal!({ id: old.id }, ctx);
		await setTime(latest.expiresAt - 1);
		assert.deepEqual(await pending(), latest);
		await setTime(latest.expiresAt);
		await assert.rejects(accept(latest.id));
		assert.equal(await pending(), null);
		await offer();
		const next = await pending();
		assert.ok(next);
		await ref.dismissDashboardProposal!({ id: next.id }, ctx);
		await ref.dismissDashboardProposal!({ id: next.id }, ctx);
		assert.equal(await pending(), null);
		await assert.rejects(accept(next.id));
		assert.equal(await ref.loadDashboard!({}, ctx), null);
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("refuses page-authored, malformed and stale proposals and drops offers on board revision", async () => {
	await onBoard(async (ref, ctx) => {
		const pending = () => ref.dashboardProposal!({}, ctx);
		assert.ok(ref.proposeDashboard);
		await assert.rejects(ref.proposeDashboard({ person: ann.person, base: 1, recipe }, ctx));
		await assert.rejects(offer({ ...recipe, panels: [recipe.panels[0]!, recipe.panels[0]!] }));
		await assert.rejects(offer(recipe, 2));
		assert.equal(await pending(), null);
		await offer();
		assert.ok(await pending());
		assert.ok((await ref.revise!({ base: 1, definition: ref.manifest!.value.definition }, ctx)).applied);
		assert.equal(await pending(), null);
		await assert.rejects(offer());
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("rejects another session's proposal even when that agent can edit this board", async () => {
	const another = await testHarness(server, { plugins: [] }, context);
	try {
		const by = { kind: "manual" } as const;
		const party = { kind: "agent", session: another.session } as const;
		const store = await thingsStore(server.host, context);
		await store.setRole(
			{ workspace: worker.workspace, thing: board, party, role: "editor", source: by, by },
			context,
		);
		await onWorker(async (ref, ctx) => {
			assert.ok(ref.proposeDashboard);
			await assert.rejects(ref.proposeDashboard({ person: ann.person, base: 1, recipe }, ctx));
		}, another);
		await onBoard(async (ref, ctx) => assert.equal(await ref.dashboardProposal!({}, ctx), null));
	} finally {
		await another.close(context);
	}
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("requires board edit for the sending worker and the addressed person", async () => {
	await onWorker(async (ref, ctx) => {
		assert.equal(await ref.proposeDashboard!({ base: 1, person: ids.person("absent"), recipe }, ctx), null);
	});
	await role(board, false, "viewer");
	assert.equal(await offer(), null);
	await role(board, false, "editor");
	await onBoard(async (ref, ctx) => assert.equal(await ref.dashboardProposal!({}, ctx), null));
	await role(board, true, "viewer");
	await onWorker(async (ref, ctx) => {
		await until(ref.state, () => !ref.proposeDashboard, within("worker loses board edit", ctx));
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("withdraws the pending offer on loss of session Send despite retained board and source permissions", async () => {
	for (const thing of [board, first, second]) await role(thing, false, "editor");
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		await offer();
		const proposal = await ref.dashboardProposal!({}, ctx);
		assert.ok(proposal);
		const accept = () =>
			ref.registerDashboardProposal!({ id: proposal.id, base: 1, binding, trustReadOnly: true }, ctx);
		try {
			await role(undefined, false, "viewer");
			assert.ok(ref.revise);
			assert.equal(await ref.dashboardProposal!({}, ctx), null);
			await assert.rejects(accept());
			assert.equal(await offer(), null);
		} finally {
			await role(undefined, false, "editor");
		}
		assert.equal(await ref.dashboardProposal!({}, ctx), null);
		await assert.rejects(accept());
		assert.equal(await ref.loadDashboard!({}, ctx), null);
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("keeps automatic startup private to a person and binding, and checks opt-in again on activation", async () => {
	const binding = await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		const input = { base: 1, binding, enabled: true };
		assert.equal(await ref.dashboardAuto!({ base: 1 }, ctx), false);
		await assert.rejects(ref.setDashboardAuto!(input, ctx));
		const plan = await register(ref, ctx, binding);
		await assert.rejects(ref.approveDashboardAuto!({ plan }, ctx));
		const deadline = AbortSignal.timeout(1000);
		await assert.rejects(ref.holdDashboard!({ base: 1, automatic: true }, withAbortSignal(deadline, ctx)));
		assert.ok(!deadline.aborted, "an automatic session hold must fail before lease acquisition without opt-in");
		await ref.setDashboardAuto!(input, ctx);
		assert.equal(await ref.dashboardAuto!({ base: 1 }, ctx), true);
		await onBoard(async (peer, call) => {
			assert.equal(await peer.dashboardSession!({}, call), null);
			assert.equal(await peer.dashboardAuto!({ base: 1 }, call), false);
			await assert.rejects(peer.setDashboardAuto!(input, call));
			for (const automatic of [true, false]) {
				const denied = AbortSignal.timeout(1000);
				await assert.rejects(peer.holdDashboard!({ base: 1, automatic }, withAbortSignal(denied, call)));
				assert.ok(!denied.aborted, "another person cannot acquire a session lease through this registration");
			}
		}, other);
		return binding;
	});
	const tab = await server.client(ann, context);
	await onBoard(async (ref, ctx) => {
		const base = 1;
		const prepare = () => ref.prepareDashboard!({ base, binding }, ctx);
		assert.equal(await ref.dashboardAuto!({ base }, ctx), true);
		const plan = await prepare();
		await onWorker(async (agent, call) => {
			if (agent.setDashboardAuto)
				await assert.rejects(agent.setDashboardAuto({ base, binding, enabled: true }, call));
			if (agent.approveDashboardAuto) await assert.rejects(agent.approveDashboardAuto({ plan }, call));
		});
		const grant = await ref.approveDashboardAuto!({ plan }, ctx);
		await assert.rejects(ref.approveDashboardAuto!({ plan }, ctx));
		await onBoard(async (peer, call) => {
			const duplicate = await peer.prepareDashboard!({ base, binding }, call);
			await assert.rejects(peer.approveDashboardAuto!({ plan: duplicate }, call));
		});
		const manual = await ref.approveDashboard!({ plan: await prepare() }, ctx);
		const pending = await prepare();
		assert.deepEqual([left.calls, right.calls], [[], []]);
		checkCycle(await ref.refreshDashboard!(grant, ctx), start, 0);
		await onBoard((peer, call) => peer.setDashboardAuto!({ base, binding, enabled: false }, call));
		assert.equal(await ref.dashboardAuto!({ base }, ctx), false);
		assert.equal(await ref.dashboardCurrent!(grant, ctx), false);
		await assert.rejects(ref.approveDashboardAuto!({ plan: pending }, ctx));
		await setTime(start + 60_000);
		await assert.rejects(ref.refreshDashboard!(grant, ctx));
		assert.equal(await ref.dashboardCurrent!(manual, ctx), true);
		checkCycle(await ref.refreshDashboard!(manual, ctx), start + 60_000, 1);
		await ref.revokeDashboard!(manual, ctx);
	}, tab);
	assert.deepEqual(order, ["left", "right", "left", "right"]);
});

it("does not let an expired automatic grant block the next visit", async () => {
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		const firstPlan = await register(ref, ctx, binding);
		await ref.setDashboardAuto!({ base: 1, binding, enabled: true }, ctx);
		const old = await ref.approveDashboardAuto!({ plan: firstPlan }, ctx);
		// The earlier tab is still linked but did not poll status while asleep.
		await setTime(firstPlan.expiresAt + 1);
		await onBoard(
			async (tab, call) => {
				const plan = await tab.prepareDashboard!({ base: 1, binding }, call);
				const fresh = await tab.approveDashboardAuto!({ plan }, call);
				await tab.revokeDashboard!(fresh, call);
			},
			await server.client(ann, context),
		);
		assert.equal(await ref.dashboardCurrent!(old, ctx), false);
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("invalidates automatic startup when the recipe, registration or board revision changes", async () => {
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		const changed = { ...binding, recipe: { ...recipe, title: "Other setup" } };
		const enable = (target: DashboardBinding) =>
			ref.setDashboardAuto!({ base: 1, binding: target, enabled: true }, ctx);
		const save = (target: DashboardBinding) =>
			ref.saveDashboard!({ base: 1, binding: target, trustReadOnly: true }, ctx);
		const opted = () => ref.dashboardAuto!({ base: 1 }, ctx);
		const manual = { ...binding, recipe: { ...recipe, refresh: 0 as const } };
		await save(manual);
		await assert.rejects(enable(manual));
		await save(binding);
		await assert.rejects(enable(changed));
		await assert.rejects(
			enable({ ...binding, bindings: binding.bindings.map((item) => ({ ...item, fingerprint: "changed" })) }),
		);
		for (const next of [binding, changed]) {
			await enable(binding);
			assert.equal(await opted(), true);
			await save(next);
			assert.equal(await opted(), false);
		}
		await enable(changed);
		await ref.removeDashboard!({}, ctx);
		await save(changed);
		assert.equal(await opted(), false);
		await enable(changed);
		const plan = await ref.prepareDashboard!({ base: 1, binding: changed }, ctx);
		assert.ok((await ref.revise!({ base: 1, definition: ref.manifest!.value.definition }, ctx)).applied);
		assert.equal(await opted(), false);
		assert.equal(await ref.dashboardAuto!({ base: 2 }, ctx), false);
		await assert.rejects(ref.approveDashboardAuto!({ plan }, ctx));
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("hides the saved session and disables automatic reads after loss of source Configure", async () => {
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		const plan = await register(ref, ctx, binding);
		await ref.setDashboardAuto!({ base: 1, binding, enabled: true }, ctx);
		assert.equal(await ref.dashboardSession!({}, ctx), worker.session);
		try {
			await role(second, false, "viewer");
			assert.equal(await ref.dashboardSession!({}, ctx), null);
			assert.equal(await ref.dashboardAuto!({ base: 1 }, ctx), false);
			await assert.rejects(ref.approveDashboardAuto!({ plan }, ctx));
			await ref.setDashboardAuto!({ base: 1, binding, enabled: false }, ctx);
		} finally {
			await role(second, false, "editor");
		}
		assert.equal(await ref.dashboardAuto!({ base: 1 }, ctx), false);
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
async function role(thing: ThingId | undefined, agent: boolean, level: "editor" | "viewer" | "none") {
	const by = { kind: "manual" } as const;
	const party = agent
		? ({ kind: "agent", session: worker.session } as const)
		: ({ kind: "person", person: ann.person } as const);
	await (
		await thingsStore(server.host, context)
	).setRole({ ...(thing && { thing }), workspace: worker.workspace, party, role: level, source: by, by }, context);
}
for (const cause of [
	"revoke",
	"cancel",
	"pause",
	"disable auto",
	"worker use",
	"person configure",
	"person edit",
] as const) {
	it(`withdraws the complete cycle on ${cause}, including loss of access to the other server`, async () => {
		// Re-check even a completed panel's permissions before delivery, and not-yet-called panels before dispatch.
		const held = cause === "person configure" ? right : left;
		const target = cause === "person edit" ? board : held === left ? second : first;
		const workerAccess = cause === "worker use";
		const roleChange = workerAccess || cause === "person edit" || cause === "person configure";
		const { reply } = held.behavior;
		try {
			await onBoard(async (ref, ctx) => {
				const automatic = cause === "disable auto" ? await discover(ref, ctx) : null;
				const autoGrant = async (binding: DashboardBinding) => {
					const plan = await register(ref, ctx, binding);
					await ref.setDashboardAuto!({ base: 1, binding, enabled: true }, ctx);
					return ref.approveDashboardAuto!({ plan }, ctx);
				};
				const grant = automatic ? await autoGrant(automatic) : await authorize(ref, ctx);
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
					else if (automatic) await ref.setDashboardAuto!({ base: 1, binding: automatic, enabled: false }, ctx);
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

it("maps two historical sources to direct, overlay and ratio views with one read per source", async () => {
	const { reply } = right.behavior;
	const to = ids.epochMs(start - 29 * 86_400_000);
	const from = to - 30 * 60_000;
	try {
		right.behavior.reply = async () => {
			order.push(right.alias);
			return mappedReply(right.calls.at(-1));
		};
		await onWorker((agent, ctx) =>
			agent.proposeDashboardWithViews!({ base: 1, person: ann.person, recipe: historyRecipe, presentation }, ctx),
		);
		await onBoard(async (ref, ctx) => {
			const before = ref.manifest!.value;
			const proposal = await ref.dashboardProposal!({}, ctx);
			assert.ok(proposal);
			const addressed = { base: 1, recipe: proposal.recipe };
			assert.deepEqual(await ref.dashboardPresentation!(addressed, ctx), presentation);
			await onBoard(
				async (peer, call) => assert.equal(await peer.dashboardPresentation!(addressed, call), null),
				other,
			);
			const binding = await discover(ref, ctx, proposal.recipe);
			await ref.registerDashboardProposalWithViews!(
				{ base: 1, binding, id: proposal.id, presentation, trustReadOnly: true },
				ctx,
			);
			const saved = await ref.dashboardPresentation!(addressed, ctx);
			assert.deepEqual(saved, presentation);
			assert.deepEqual([left.calls, right.calls], [[], []]);
			const { id, snapshot } = await ref.readDashboardRange!({ base: 1, binding, minutes: 30, to }, ctx);
			assert.deepEqual(snapshot.window, { from, to });
			assert.deepEqual(order, ["left", "right"]);
			for (const local of [left, right])
				assert.deepEqual(local.calls, [
					{ name: local.name, arguments: { start: from, end: to, sample: `${local.alias}:demo` } },
				]);
			assert.deepEqual(
				snapshot.panels.map((p) => p.series.length),
				[2, 2],
			);
			const result = dashboardViews({ ...binding.recipe, ...saved }, snapshot);
			assert.ok(result);
			assert.deepEqual(result.window, snapshot.window);
			assert.deepEqual(
				result.panels.map((p) => [p.id, p.series.length]),
				[
					["direct", 2],
					["mapped", 2],
					["combined", 4],
					["ratio", 2],
				],
			);
			const [direct, mapped, overlay, ratio] = result.panels;
			assert.deepEqual(direct!.series[0]!.samples, snapshot.panels[0]!.series[0]!.samples);
			assert.deepEqual(
				mapped!.series
					.find((s) => s.label === "north")!
					.samples.slice(0, 4)
					.map((p) => p.value),
				[2, 0, null, 2],
			);
			assert.deepEqual(
				overlay!.series.map((s) => s.label),
				["Panel 1 · north", "Panel 1 · south", "Panel 2 · south", "Panel 2 · north"],
			);
			assert.deepEqual(
				overlay!.series.map((s) => s.samples),
				snapshot.panels.flatMap((p) => p.series.map((s) => s.samples)),
			);
			assert.deepEqual(
				ratio!.series.map((s) => [s.label, s.unit]),
				[
					["north", "scalar"],
					["south", "scalar"],
				],
			);
			for (const series of ratio!.series) {
				const expected = Array.from({ length: 30 }, (_, i) => ({
					at: from + i * 60_000,
					value: series.label === "south" ? (20 + i) / 4 : i === 1 || i === 2 ? null : i / 2,
				}));
				assert.deepEqual(series.samples, expected);
			}
			assert.doesNotMatch(JSON.stringify(result), /diagnostic|read_counts|read_metrics/);
			assert.deepEqual(await ref.loadDashboard!({}, ctx), binding);
			assert.deepEqual(ref.manifest!.value, before);
			assert.equal(await ref.dashboardCurrent!({ id }, ctx), true);
			await assert.rejects(ref.refreshDashboard!({ id }, ctx));
			await setTime(start + 300_001);
			assert.equal(await ref.dashboardCurrent!({ id }, ctx), false);
		});
		assert.deepEqual(order, ["left", "right"]);
	} finally {
		right.behavior.reply = reply;
	}
});

it("keeps registered views on failed edits and refuses mismatched source hints", async () => {
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx, historyRecipe);
		const input = { base: 1, binding, trustReadOnly: true };
		const sourceHints = [left, right].map(({ name, alias }) => ({ alias, server: `Fixture ${alias}`, tool: name }));
		const metadata = { ...presentation, sourceHints };
		await ref.saveDashboardWithViews!({ ...input, presentation: metadata }, ctx);
		const lookup = () => ref.dashboardPresentation!({ base: 1, recipe: historyRecipe }, ctx);
		assert.deepEqual(await lookup(), metadata);
		const mismatch = { ...sourceHints[0]!, server: sourceHints[1]!.server };
		await assert.rejects(
			ref.saveDashboardWithViews!({ ...input, presentation: { ...metadata, sourceHints: [mismatch] } }, ctx),
		);
		await assert.rejects(
			ref.saveDashboardWithViews!(
				{ ...input, presentation: { views: [{ ...presentation.views![0]!, inputs: ["missing"] }] } },
				ctx,
			),
		);
		const changed = { ...binding, recipe: { ...historyRecipe, title: "Edited" } };
		await assert.rejects(ref.saveDashboard!({ ...input, binding: changed }, ctx));
		assert.deepEqual(await lookup(), metadata);
		assert.deepEqual(await ref.loadDashboard!({}, ctx), binding);
		await ref.saveDashboardWithViews!({ ...input, presentation: {} }, ctx);
		assert.equal((await lookup())?.views, undefined);
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("stops an earlier window between sources when another tab replaces the saved setup", async () => {
	const { reply } = left.behavior;
	const tab = await server.client(ann, context);
	try {
		await onBoard(async (ref, ctx) => {
			const binding = await discover(ref, ctx);
			const saved = { base: 1, binding, trustReadOnly: true };
			await ref.saveDashboard!(saved, ctx);
			const changed = { ...binding, recipe: { ...recipe, title: "Replacement" } };
			const input = { base: 1, binding, minutes: 15 as const, to: ids.epochMs(start - 86_400_000) };
			let replacement: Promise<unknown> | undefined;
			left.behavior.reply = async (cancelled) => {
				replacement = onBoard((peer, call) => peer.saveDashboard!({ ...saved, binding: changed }, call), tab);
				await replacement;
				return reply(cancelled);
			};
			await assert.rejects(ref.readDashboardRange!(input, ctx));
			// The first tab can hear about the cancelled cycle before the saving tab gets its confirmation.
			assert.ok(replacement);
			await replacement;
			assert.deepEqual(await ref.loadDashboard!({}, ctx), changed);
			await assert.rejects(ref.readDashboardRange!(input, ctx));
		});
		assert.equal(left.calls.length, 1);
		assert.equal(right.calls.length, 0);
	} finally {
		left.behavior.reply = reply;
	}
});

it("rejects unregistered, out-of-scope and stale historical reads before dispatch", async () => {
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		const input = { base: 1, binding, minutes: 15 as const, to: ids.epochMs(start - 3_600_000) };
		await assert.rejects(ref.readDashboardRange!(input, ctx));
		await ref.saveDashboard!({ base: 1, binding, trustReadOnly: true }, ctx);
		await onBoard(async (peer, call) => {
			await assert.rejects(peer.readDashboardRange!(input, call));
		}, other);
		await onWorker(async (agent, call) => {
			if (agent.readDashboardRange) await assert.rejects(agent.readDashboardRange(input, call));
		});
		for (const to of [start + 60_000, start - 1, start - 30 * 86_400_000 - 60_000])
			await assert.rejects(ref.readDashboardRange!({ ...input, to: ids.epochMs(to) }, ctx));
		const edited = {
			...binding,
			recipe: { ...binding.recipe, filters: [{ ...recipe.filters[0]!, value: "changed" }] },
		};
		await assert.rejects(ref.readDashboardRange!({ ...input, binding: edited }, ctx));
		await role(second, false, "viewer");
		try {
			await assert.rejects(ref.readDashboardRange!(input, ctx));
		} finally {
			await role(second, false, "editor");
		}
		assert.ok((await ref.revise!({ base: 1, definition: ref.manifest!.value.definition }, ctx)).applied);
		await assert.rejects(ref.readDashboardRange!(input, ctx));
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("rejects overlapping history reads and never turns a paused automatic grant back on", async () => {
	const { reply } = left.behavior;
	try {
		await onBoard(async (ref, ctx) => {
			const binding = await discover(ref, ctx);
			const plan = await register(ref, ctx, binding);
			await ref.setDashboardAuto!({ base: 1, binding, enabled: true }, ctx);
			const grant = await ref.approveDashboardAuto!({ plan }, ctx);
			await ref.pauseDashboard!(grant, ctx);
			const request = { base: 1, binding, minutes: 15 as const, to: ids.epochMs(start - 3_600_000) };
			const read = () => ref.readDashboardRange!(request, ctx);
			let denied = false;
			left.behavior.reply = async (cancelled) => {
				if (left.calls.length === 1) {
					await assert.rejects(read());
					denied = true;
				}
				return reply(cancelled);
			};
			const { id, snapshot } = await read();
			assert.ok(denied);
			checkCycle(snapshot, request.to, 0);
			await ref.revokeDashboard!({ id }, ctx);
			assert.equal(await ref.dashboardAuto!({ base: 1 }, ctx), true);
			await setTime(start + 60_000);
			await assert.rejects(ref.refreshDashboard!(grant, ctx));
			await ref.revokeDashboard!(grant, ctx);
		});
		assert.deepEqual(order, ["left", "right"]);
	} finally {
		left.behavior.reply = reply;
	}
});

it("reads a one-shot latest range without modifying or reactivating the saved cadence", async () => {
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		await ref.saveDashboard!({ base: 1, binding, trustReadOnly: true }, ctx);
		const { id, snapshot } = await ref.readDashboardRange!({ base: 1, binding, minutes: 60, to: null }, ctx);
		assert.deepEqual(snapshot.window, { from: start - 3_600_000, to: start });
		assert.equal(snapshot.panels[0]!.series[0]!.samples.length, 60);
		await setTime(start + 60_000);
		await assert.rejects(ref.refreshDashboard!({ id }, ctx));
		assert.deepEqual(await ref.loadDashboard!({}, ctx), binding);
		assert.equal(await ref.dashboardAuto!({ base: 1 }, ctx), false);
		await ref.revokeDashboard!({ id }, ctx);
		assert.equal(await ref.dashboardCurrent!({ id }, ctx), false);
	});
	assert.deepEqual(order, ["left", "right"]);
});

it("delivers seven grouped panels over the worker and page links and plots all 260 streams", async () => {
	await page.root(async (call) => {
		const mcp = await call.get(McpServerKind.contract, { workspace: worker.workspace, thing: second });
		const { tool, reply } = right.behavior;
		const from = start - 30 * 60_000;
		try {
			right.behavior.tool = metricTool;
			right.behavior.reply = async () => largeReply(from, right.calls.length - 1);
			await mcp.reconnect!(call);
			await onBoard(async (ref, ctx) => {
				const binding = await discover(ref, ctx, largeRecipe);
				const plan = await register(ref, ctx, {
					...binding,
					bindings: binding.bindings.filter(({ alias }) => alias === right.alias),
				});
				const grant = await ref.approveDashboard!({ plan }, ctx);
				const { panels, window } = await ref.refreshDashboard!(grant, ctx);
				assert.equal(left.calls.length, 0);
				assert.equal(right.calls.length, widths.length);
				assert.deepEqual(window, { from, to: start });
				assert.deepEqual(
					panels.map((panel) => panel.series.length),
					widths,
				);
				// Follow Trend's channel selection, shared numeric buffers and SVG path projection.
				const { buffers } = plotCursor();
				for (const [index, panel] of panels.entries()) {
					assert.equal(panel.id, largeRecipe.panels[index]!.id);
					const lines = channels(panel.series).map((s) => columns(s, jsEngine, window, buffers));
					assert.equal(lines.length, widths[index]);
					const domain = scale(lines);
					for (const [n, line] of lines.entries()) {
						assert.equal(line.series.label, scope(n));
						assert.equal(line.end - line.start, 30);
						for (let i = 0; i < 30; i++) {
							assert.equal(line.times[i], from + i * 60_000);
							assert.equal(line.values[i], i === 1 ? NaN : index * 10000 + n * 100 + i);
						}
						assert.match(path(jsEngine, line, 480, window, domain, false), /^M.+M/);
					}
				}
				await ref.revokeDashboard!(grant, ctx);
			});
		} finally {
			right.behavior.tool = tool;
			right.behavior.reply = reply;
			await mcp.reconnect!(call);
		}
	}, context);
});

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

// Every live visit below keeps its own real server client and board hold, even for the same person.
async function enableVisits(ref: Board, ctx: Context) {
	const binding = await discover(ref, ctx);
	await ref.saveDashboard!({ base: 1, binding, trustReadOnly: true }, ctx);
	await ref.setDashboardAuto!({ base: 1, binding, enabled: true }, ctx);
	return binding;
}
async function visit(ref: Board, ctx: Context, binding: DashboardBinding) {
	const plan = await ref.prepareDashboard!({ base: 1, binding }, ctx);
	const { id, following } = await ref.approveDashboardVisit!({ plan }, ctx);
	assert.equal(id, plan.id);
	const ticket = { id };
	return {
		ref,
		ctx,
		plan,
		ticket,
		following,
		current: () => ref.dashboardCurrent!(ticket, ctx),
		refresh: (signal?: AbortSignal) => ref.refreshDashboard!(ticket, signal ? withAbortSignal(signal, ctx) : ctx),
		pause: () => ref.pauseDashboard!(ticket, ctx),
		revoke: () => ref.revokeDashboard!(ticket, ctx),
		follow: (signal?: AbortSignal) => ref.followDashboard!(ticket, signal ? withAbortSignal(signal, ctx) : ctx),
	};
}
type Visit = Awaited<ReturnType<typeof visit>>;
async function withVisits(
	run: (primary: Visit, follower: Visit, binding: DashboardBinding) => Promise<void>,
	later = 0,
) {
	const phone = await server.client(ann, context);
	await onBoard(async (ref, ctx) => {
		const binding = await enableVisits(ref, ctx);
		const primary = await visit(ref, ctx, binding);
		assert.equal(primary.following, false);
		if (later) await setTime(start + later);
		await onBoard(async (peer, call) => {
			const follower = await visit(peer, call, binding);
			assert.equal(follower.following, true);
			assert.notEqual(follower.ticket.id, primary.ticket.id);
			await run(primary, follower, binding);
		}, phone);
	});
}
// Attach a rejection handler immediately: revoke and page release can settle a blocked call before its caller resumes.
function listening(view: Visit, signal?: AbortSignal) {
	const limit = AbortSignal.timeout(2000);
	const pending = view.follow(signal ? AbortSignal.any([signal, limit]) : limit);
	void pending.catch(() => {});
	return {
		async result() {
			try {
				return await pending;
			} finally {
				assert.ok(!limit.aborted, "waiting for a live snapshot or handoff");
			}
		},
		async denied() {
			await assert.rejects(pending);
			assert.ok(!limit.aborted, "the server must withdraw a blocked follow without relying on the test deadline");
		},
	};
}

it("live visits elect one primary under concurrent approvals and fan out exactly one complete read to three clients", async () => {
	const phone = await server.client(ann, context),
		tablet = await server.client(ann, context);
	await onBoard(async (ref, ctx) => {
		const binding = await enableVisits(ref, ctx);
		const initial = ref.manifest!.value;
		await onBoard(
			(peer, call) =>
				onBoard(async (third, thirdCall) => {
					const visits = await Promise.all([
						visit(ref, ctx, binding),
						visit(peer, call, binding),
						visit(third, thirdCall, binding),
					]);
					assert.equal(new Set(visits.map((v) => v.ticket.id)).size, 3);
					const primary = visits.find((v) => !v.following);
					assert.ok(primary);
					const followers = visits.filter((v) => v.following);
					assert.equal(followers.length, 2);
					for (const [i, at] of [start, start + 60_000].entries()) {
						if (i) await setTime(at);
						const waits = followers.map((v) => listening(v));
						for (const follower of followers) {
							assert.equal(await follower.current(), true);
							await assert.rejects(follower.refresh());
							await listening(follower).denied();
						}
						const attempts: PromiseSettledResult<DashboardResult>[] = await Promise.allSettled([
							primary.refresh(),
							primary.refresh(),
						]);
						const live = attempts.filter((x) => x.status === "fulfilled");
						assert.equal(live.length, 1);
						checkCycle(live[0]!.value, at, i);
						for (const wait of waits)
							assert.deepEqual(await wait.result(), {
								snapshot: live[0]!.value,
								serverNow: at,
								nextAt: at + 60_000,
							});
						assert.equal(left.calls.length, i + 1);
						assert.equal(right.calls.length, i + 1);
					}
					assert.deepEqual(ref.manifest!.value, initial);
					assert.equal(worker.sections().size, 0);
				}, tablet),
			phone,
		);
	});
});

it("live visits require opt-in and private tickets bound to one page, not merely the person or session", async () => {
	await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		const plan = await register(ref, ctx, binding);
		await assert.rejects(ref.approveDashboardVisit!({ plan }, ctx));
		await ref.setDashboardAuto!({ base: 1, binding, enabled: true }, ctx);
		const primary = await visit(ref, ctx, binding);
		await onBoard(
			async (peer, call) => {
				const prepared = await peer.prepareDashboard!({ base: 1, binding }, call);
				await assert.rejects(ref.approveDashboardVisit!({ plan: prepared }, ctx));
				const follower = await peer.approveDashboardVisit!({ plan: prepared }, call);
				assert.ok(follower.following);
				const ticket = { id: follower.id };
				await assert.rejects(peer.approveDashboardVisit!({ plan: prepared }, call));
				await assert.rejects(peer.refreshDashboard!(primary.ticket, call));
				for (const client of [page, other])
					await onBoard(async (foreign, c) => {
						assert.equal(await foreign.dashboardCurrent!(ticket, c), false);
						await assert.rejects(foreign.followDashboard!(ticket, c));
						await assert.rejects(foreign.revokeDashboard!(ticket, c));
						await assert.rejects(foreign.pauseDashboard!(ticket, c));
						if (client === other) {
							assert.equal(await foreign.loadDashboard!({}, c), null);
							await assert.rejects(foreign.prepareDashboard!({ base: 1, binding }, c));
							await assert.rejects(foreign.approveDashboardVisit!({ plan: prepared }, c));
						}
					}, client);
				await onWorker(async (agent, c) => {
					if (agent.followDashboard) await assert.rejects(agent.followDashboard(ticket, c));
					if (agent.approveDashboardVisit)
						await assert.rejects(agent.approveDashboardVisit({ plan: prepared }, c));
				});
				assert.equal(await peer.dashboardCurrent!(ticket, call), true);
				assert.equal(await primary.current(), true);
			},
			await server.client(ann, context),
		);
	});
	assert.deepEqual([left.calls, right.calls], [[], []]);
});

it("live visits never replay an earlier frame or return another ticket’s manual and historical reads", async () => {
	await withVisits(async (primary, follower, binding) => {
		const { ref, ctx } = primary;
		checkCycle(await primary.refresh(), start, 0);
		const wait = listening(follower);
		assert.equal(await follower.current(), true);
		const plan = await ref.prepareDashboard!({ base: 1, binding }, ctx);
		const manual = await ref.approveDashboard!({ plan }, ctx);
		await assert.rejects(ref.followDashboard!(manual, ctx));
		checkCycle(await ref.refreshDashboard!(manual, ctx), start, 1);
		const to = ids.epochMs(start - 3_600_000);
		const history = await ref.readDashboardRange!({ base: 1, binding, minutes: 15, to }, ctx);
		checkCycle(history.snapshot, to, 2);
		await assert.rejects(ref.followDashboard!({ id: history.id }, ctx));
		await setTime(start + 60_000);
		const latest = await primary.refresh();
		checkCycle(latest, start + 60_000, 3);
		assert.deepEqual(await wait.result(), { snapshot: latest, serverNow: start + 60_000, nextAt: start + 120_000 });
		assert.equal(left.calls.length, 4);
		assert.equal(right.calls.length, 4);
	});
});

it("live visits promote only one of two waiting followers; a late arrival gets no replay", async () => {
	await withVisits(async (primary, follower, binding) => {
		checkCycle(await primary.refresh(), start, 0);
		await onBoard(
			async (ref, ctx) => {
				const late = await visit(ref, ctx, binding);
				assert.ok(late.following);
				const candidates = [follower, late].map((view) => ({ view, wait: listening(view) }));
				for (const { view } of candidates) assert.ok(await view.current());
				await primary.revoke();
				const promoted = await Promise.race(
					candidates.map(async ({ view, wait }) => ({ view, reply: await wait.result() })),
				);
				assert.deepEqual(promoted.reply, { snapshot: null, serverNow: start, nextAt: start + 60_000 });
				const remaining = candidates.find(({ view }) => view !== promoted.view)!;
				await setTime(start + 60_000);
				await assert.rejects(remaining.view.refresh());
				const snapshot = await promoted.view.refresh();
				checkCycle(snapshot, start + 60_000, 1);
				assert.deepEqual(await remaining.wait.result(), {
					snapshot,
					serverNow: start + 60_000,
					nextAt: start + 120_000,
				});
				assert.deepEqual(order, ["left", "right", "left", "right"]);
			},
			await server.client(ann, context),
		);
	});
});

for (const action of ["pause", "revoke", "expire"] as const) {
	it(`live visits hand off on primary ${action} without resetting the cadence`, async () => {
		// The worker checks real wall time: keep the grant valid there while the server simulates expiry.
		if (action === "expire") {
			start = Date.now() + 20_000 - 3_600_000;
			await setTime(start);
		}
		await withVisits(
			async (primary, follower) => {
				const at = action === "expire" ? primary.plan.expiresAt - 50_000 : start;
				await setTime(at);
				const first = listening(follower);
				assert.equal(await follower.current(), true);
				const snapshot = await primary.refresh();
				checkCycle(snapshot, Math.floor(at / 60_000) * 60_000, 0);
				assert.deepEqual(await first.result(), { snapshot, serverNow: at, nextAt: at + 60_000 });
				const next = listening(follower);
				assert.equal(await follower.current(), true);
				if (action === "pause") await primary.pause();
				else if (action === "revoke") await primary.revoke();
				else {
					await setTime(primary.plan.expiresAt);
					assert.equal(await follower.current(), true);
				}
				assert.deepEqual(await next.result(), {
					snapshot: null,
					serverNow: action === "expire" ? primary.plan.expiresAt : at,
					nextAt: at + 60_000,
				});
				assert.equal(await primary.current(), action === "pause");
				await setTime(at + 59_999);
				await assert.rejects(follower.refresh());
				await assert.rejects(primary.refresh());
				// The worker checks its own clock: a fresh window after the injected expiry can be in its future.
				if (action === "expire") {
					assert.deepEqual(order, ["left", "right"]);
					return;
				}
				await setTime(at + 60_000);
				checkCycle(await follower.refresh(), Math.floor((at + 60_000) / 60_000) * 60_000, 1);
				assert.deepEqual(order, ["left", "right", "left", "right"]);
			},
			action === "expire" ? 120_000 : 0,
		);
	});
}

for (const action of ["pause", "revoke", "abort", "disable", "replace", "permission loss"] as const) {
	it(`live visits withdraw a waiting follower on ${action}, even during the last input`, async () => {
		const { reply } = right.behavior;
		try {
			await withVisits(async (primary, follower, binding) => {
				const stop = new AbortController();
				const wait = listening(follower, stop.signal);
				assert.equal(await follower.current(), true);
				const { ref, ctx } = primary;
				const global = action === "disable" || action === "replace" || action === "permission loss";
				const entered = Promise.withResolvers<void>();
				const release = Promise.withResolvers<void>();
				right.behavior.reply = async (cancelled) => {
					entered.resolve();
					await Promise.race([release.promise, delay(2500, undefined, { ref: false })]);
					return reply(cancelled);
				};
				const reading = Promise.allSettled([primary.refresh()]);
				try {
					assert.ok(
						await Promise.race([
							entered.promise.then(() => true),
							reading.then(() => false),
							delay(1500, false, { ref: false }),
						]),
						"waiting for second source",
					);
					if (action === "pause") await follower.pause();
					else if (action === "revoke") await follower.revoke();
					else if (action === "abort") stop.abort();
					else if (action === "disable") await ref.setDashboardAuto!({ base: 1, binding, enabled: false }, ctx);
					else if (action === "replace") await ref.saveDashboard!({ base: 1, binding, trustReadOnly: true }, ctx);
					else await role(first, false, "viewer");
				} finally {
					release.resolve();
				}
				const [outcome] = await reading;
				await wait.denied();
				assert.equal(await follower.current(), action === "pause");
				await listening(follower).denied();
				await assert.rejects(follower.refresh());
				if (global) {
					assert.equal(outcome.status, "rejected");
					assert.equal(await primary.current(), false);
				} else {
					assert.equal(outcome.status, "fulfilled");
					checkCycle(outcome.value, start, 0);
					assert.equal(await primary.current(), true);
				}
				assert.equal(left.calls.length, 1);
				assert.equal(right.calls.length, 1);
			});
		} finally {
			right.behavior.reply = reply;
			if (action === "permission loss") await role(first, false, "editor");
		}
	});
}

it("live visits cancel an in-flight primary on hide and preserve cadence for its successor", async () => {
	const { reply } = left.behavior;
	try {
		await withVisits(async (primary, follower) => {
			const wait = listening(follower);
			assert.equal(await follower.current(), true);
			const entered = Promise.withResolvers<{ cancelled: Promise<void> }>();
			const release = Promise.withResolvers<void>();
			left.behavior.reply = async (cancelled) => {
				entered.resolve({ cancelled });
				await Promise.race([release.promise, delay(2500, undefined, { ref: false })]);
				return reply(cancelled);
			};
			const stop = new AbortController();
			const reading = Promise.allSettled([primary.refresh(stop.signal)]);
			try {
				const request = await Promise.race([
					entered.promise,
					reading.then(() => null),
					delay(1500, null, { ref: false }),
				]);
				assert.ok(request, "waiting for primary MCP call");
				stop.abort();
				assert.equal(
					await Promise.race([request.cancelled, delay(1500, true, { ref: false })]),
					undefined,
					"worker cancels primary MCP call",
				);
			} finally {
				release.resolve();
			}
			assert.equal((await reading)[0].status, "rejected");
			assert.deepEqual(await wait.result(), { snapshot: null, serverNow: start, nextAt: start + 60_000 });
			assert.equal(await primary.current(), false);
			assert.equal(left.calls.length, 1);
			assert.equal(right.calls.length, 0);
			await setTime(start + 59_999);
			await assert.rejects(follower.refresh());
			await setTime(start + 60_000);
			const snapshot = await follower.refresh();
			assert.equal(snapshot.window.to, start + 60_000);
			assert.equal(left.calls.length, 2);
			assert.equal(right.calls.length, 1);
		});
	} finally {
		left.behavior.reply = reply;
	}
});

it("live visits stop the group on source error without retrying, promoting or delivering partial data", async () => {
	const { reply } = right.behavior;
	try {
		right.behavior.reply = async () => ({
			isError: true,
			content: [{ type: "text", text: "private fixture diagnostic" }],
		});
		await withVisits(async (primary, follower) => {
			const wait = listening(follower);
			assert.equal(await follower.current(), true);
			await assert.rejects(primary.refresh(), (error) => {
				assert.ok(isChordError(error));
				assert.doesNotMatch(String(error), /private fixture diagnostic/);
				return true;
			});
			await wait.denied();
			await setTime(start + 60_000);
			for (const view of [primary, follower]) {
				assert.equal(await view.current(), false);
				await assert.rejects(view.refresh());
				await listening(view).denied();
			}
			assert.equal(left.calls.length, 1);
			assert.equal(right.calls.length, 1);
		});
	} finally {
		right.behavior.reply = reply;
	}
});

it("live visits preserve v8 leader exclusivity and withhold follower methods from v8 and viewer clients", async () => {
	const binding = await onBoard(enableVisits);
	const legacy = await server.client(ann, context);
	await legacy.root(
		async (ctx) => {
			const ref = await ctx.get(BoardKindV8.contract, { thing: board, workspace: worker.workspace });
			assert.equal(Reflect.get(ref, "approveDashboardVisit"), undefined);
			assert.equal(Reflect.get(ref, "followDashboard"), undefined);
			const plan = await ref.prepareDashboard!({ base: 1, binding }, ctx);
			const grant = await ref.approveDashboardAuto!({ plan }, ctx);
			await onBoard(async (peer, call) => {
				const duplicate = await peer.prepareDashboard!({ base: 1, binding }, call);
				await assert.rejects(peer.approveDashboardAuto!({ plan: duplicate }, call));
				const follower = await visit(peer, call, binding);
				assert.ok(follower.following);
				const waiting = listening(follower);
				assert.equal(await follower.current(), true);
				const snapshot = await ref.refreshDashboard!(grant, ctx);
				checkCycle(snapshot, start, 0);
				assert.deepEqual(await waiting.result(), { snapshot, serverNow: start, nextAt: start + 60_000 });
			});
			await ref.revokeDashboard!(grant, ctx);
		},
		withAbortSignal(AbortSignal.timeout(1800), within("v8 client completes live round trip", context)),
	);
	await role(board, false, "viewer");
	await onBoard(async (ref, ctx) => {
		await until(ref.state, () => !ref.revise, within("viewer board permissions", ctx));
		assert.equal(ref.approveDashboardVisit, undefined);
		assert.equal(ref.followDashboard, undefined);
	});
	assert.deepEqual(order, ["left", "right"]);
});

it("live visits release a closed primary page, promote the linked follower and refuse the stale id on return", async () => {
	const holds = server.host.references(BoardKind.contract);
	const primary = await server.client(ann, context);
	await onBoard(async (ref, ctx) => {
		const binding = await enableVisits(ref, ctx);
		const { ticket, follower, waiting } = await onBoard(async (peer, call) => {
			const owner = await visit(peer, call, binding);
			const follower = await visit(ref, ctx, binding);
			assert.ok(follower.following);
			const first = listening(follower);
			assert.ok(await follower.current());
			const snapshot = await owner.refresh();
			assert.deepEqual(await first.result(), { snapshot, serverNow: start, nextAt: start + 60_000 });
			const waiting = listening(follower);
			assert.ok(await follower.current());
			return { ticket: owner.ticket, follower, waiting };
		}, primary);
		await until(
			holds,
			(rows) => rows.filter((r) => r.params.thing === board && r.principal?.kind === "person").length === 1,
			within("primary board hold released", ctx),
		);
		assert.deepEqual(await waiting.result(), { snapshot: null, serverNow: start, nextAt: start + 60_000 });
		await onBoard(async (peer, call) => {
			assert.equal(await peer.dashboardCurrent!(ticket, call), false);
			await assert.rejects(peer.refreshDashboard!(ticket, call));
			const replacement = await visit(peer, call, binding);
			assert.ok(replacement.following);
			assert.notEqual(replacement.ticket.id, ticket.id);
			const next = listening(replacement);
			assert.ok(await replacement.current());
			await setTime(start + 60_000);
			const snapshot = await follower.refresh();
			checkCycle(snapshot, start + 60_000, 1);
			assert.deepEqual(await next.result(), { snapshot, serverNow: start + 60_000, nextAt: start + 120_000 });
		}, primary);
	});
});

// This case closes the shared harness. Keep it last: only the data directory survives the restart.
it("persists opt-in and a seven-day offer without waking an offline session or replaying a grant", async () => {
	const pendingBoard = await makeBoard();
	const target = { workspace: worker.workspace, thing: pendingBoard };
	await worker.host.root(async (ctx) => {
		const ref = await ctx.get(BoardKind.contract, target);
		await ref.proposeDashboard!({ person: ann.person, base: 1, recipe }, ctx);
	}, context);
	const proposal = await page.root(
		async (ctx) => (await ctx.get(BoardKind.contract, target)).dashboardProposal!({}, ctx),
		context,
	);
	assert.ok(proposal);
	const preserved = await onBoard(async (ref, ctx) => {
		const binding = await discover(ref, ctx);
		const plan = await register(ref, ctx, binding);
		await ref.setDashboardAuto!({ base: 1, binding, enabled: true }, ctx);
		const grant = await ref.approveDashboard!({ plan }, ctx);
		assert.equal(worker.sections().size, 0);
		await worker.close(within("the dashboard worker stops", context));
		await assert.rejects(ref.refreshDashboard!(grant, ctx));
		await assert.rejects(ref.prepareDashboard!({ base: 1, binding }, ctx));
		assert.deepEqual(await ref.dashboardSources!({}, ctx), []);
		assert.deepEqual([left.calls, right.calls], [[], []]);
		return { grant, binding };
	});
	await setTime(proposal.expiresAt - 1);
	server = await server.restart(within("restart the disposable dashboard server", context));
	page = await server.client(ann, context);
	await onBoard(async (ref, ctx) => {
		assert.equal(await ref.dashboardSession!({}, ctx), worker.session);
		assert.deepEqual(await ref.loadDashboard!({}, ctx), preserved.binding);
		assert.equal(await ref.dashboardAuto!({ base: 1 }, ctx), true);
		assert.equal(await ref.dashboardCurrent!(preserved.grant, ctx), false);
		await assert.rejects(ref.refreshDashboard!(preserved.grant, ctx));
		assert.deepEqual(await ref.dashboardSources!({}, ctx), []);
		await ref.setDashboardAuto!({ base: 1, binding: preserved.binding, enabled: false }, ctx);
		assert.equal(await ref.dashboardAuto!({ base: 1 }, ctx), false);
	});
	await page.root(async (ctx) => {
		const pending = await ctx.get(BoardKind.contract, target);
		assert.deepEqual(await pending.dashboardProposal!({}, ctx), proposal);
		assert.equal(await pending.dashboardSession!({}, ctx), worker.session);
		await setTime(proposal.expiresAt);
		assert.equal(await pending.dashboardProposal!({}, ctx), null);
		assert.equal(await pending.dashboardSession!({}, ctx), null);
	}, context);
	assert.deepEqual([left.calls, right.calls], [[], []]);
});
