// A page client, the real Strata worker facet and Pi's MCP thing are the boundaries under test.
// The harness requires a faux provider. No conversation, model turn or configured endpoint is used.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as context,
	type Context,
	isChordError,
	type Reference,
	type ThingId,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { type McpServerId, McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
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
import { BoardKind, type BoardId } from "../contract.ts";
import { McpChannel } from "../source/mcp-channel.ts";
import { database, counts, fixture, now, response, rpcFailure, tool } from "./mcp-fixture.ts";

const repository = await pluginRepository("strata");
const dir = await mkdtemp(join(tmpdir(), "strata-mcp-"));
const clock = join(dir, "clock");
const allowed = join(dir, "allowed");

const query =
	"sum:gcp.cloudsql.database.postgresql.new_connection_count{database_id:fixture-project:sample}.as_count()";
const name = "Synthetic counts";
let server: TestServer;
let worker: TestHarness;
let local: Awaited<ReturnType<typeof fixture>>;
let ann: PagePerson;
let board: BoardId;
let source: McpServerId;
let other: McpServerId;
type Client = Awaited<ReturnType<TestServer["client"]>>;
let client: Client;

before(async () => {
	await writeFile(clock, String(now));
	await writeFile(allowed, "");
	await writeFile(
		join(repository, "plugins/strata/server.ts"),
		`import { fixtureServer } from "./test/mcp-entry.ts";\nexport default fixtureServer(${JSON.stringify(clock)},${JSON.stringify(allowed)});\n`,
	);
	local = await fixture();
	server = await testServer({ plugins: [repository, TEST_MODEL_PROVIDER], recording: "none" }, context);
	worker = await testHarness(
		server,
		{ plugins: [repository, builtInPlugin("mentions"), builtInPlugin("mcp")] },
		context,
	);
	const workspace = worker.workspace;
	const by = { kind: "person", person: (await owner(server, context)).person } as const;
	await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		board = (await makeThing(things, BoardKind, { workspace, by, name: "Trial", input: {} }, ctx)).thing;
		const make = () =>
			makeThing(
				things,
				McpServerKind,
				{ workspace, by, name, input: { transport: { kind: "http", url: local.url } } },
				ctx,
			);
		source = (await make()).thing;
		other = (await make()).thing;
	}, context);
	ann = await person(server, { name: "Ann", in: [workspace] }, context);
	client = await server.client(ann, context);
	await onBoard(async (ref, ctx) => {
		assert.deepEqual(await ref.mcpSources!({}, ctx), []);
		await assert.rejects(prepare(ref, ctx));
	});
	await writeFile(allowed, source);
	await worker.restart(within("the opted-in harness worker", context));
	await onBoard(ready);
});
after(async () => {
	try {
		await worker?.close(context);
	} finally {
		try {
			await server?.close(context);
		} finally {
			await local?.close();
			await rm(dir, { recursive: true, force: true });
		}
	}
});

type Board = Reference<typeof BoardKind.contract>;
function onBoard<A>(run: (ref: Board, ctx: Context) => Promise<A>, who = client) {
	return who.root(
		async (ctx) => run(await ctx.get(BoardKind.contract, { workspace: worker.workspace, thing: board }), ctx),
		context,
	);
}
const prepare = (ref: Board, ctx: Context) =>
	ref.prepareMcp!({ database, source, base: ref.manifest!.value.revision }, ctx);
async function ready(ref: Board, ctx: Context) {
	const deadline = AbortSignal.timeout(2000);
	while (!deadline.aborted) {
		const sources = await ref.mcpSources!({}, ctx);
		if (sources.length) {
			assert.deepEqual(sources, [{ id: source, name }]);
			return;
		}
		await delay(10);
	}
	assert.fail("waiting for the running worker's trusted source report");
}

it("lists only the trusted thing, never its same-name neighbor", async () => {
	await worker.host.root(async (ctx) => {
		const channel = await ctx.get(McpChannel, { session: worker.session });
		assert.ok(channel.allowed.value);
		assert.notEqual(channel.allowed.value, source);
		assert.notEqual(channel.allowed.value, other);
	}, context);
	await onBoard(async (ref, ctx) => {
		await ready(ref, ctx);
		await assert.rejects(ref.prepareMcp!({ base: 1, database, source: other }, ctx));
		await assert.rejects(ref.prepareMcp!({ base: 1, database: "fixture:*", source }, ctx));
	});
	assert.deepEqual(local.calls, []);
});

it("reveals neither the trusted source ID nor the mailbox to another session", async () => {
	const another = await testHarness(server, { plugins: [] }, context);
	try {
		const here = await worker.host.root(
			async (ctx) => (await ctx.get(McpChannel, { session: worker.session })).allowed.value,
			context,
		);
		await another.host.root(async (ctx) => {
			await assert.rejects(ctx.get(McpChannel, { session: worker.session }), { code: "forbidden" });
			const own = await ctx.get(McpChannel, { session: another.session });
			assert.notEqual(own.allowed.value, source);
			assert.notEqual(own.allowed.value, here);
			assert.equal(own.pending.value, null);
		}, context);
		await client.root(async (ctx) => {
			await assert.rejects(ctx.get(McpChannel, { session: worker.session }), { code: "forbidden" });
		}, context);
	} finally {
		await another.close(context);
	}
});

it("sends exactly one fixed call through the worker only after approval; the projection is private", async () => {
	await onBoard(async (ref, ctx) => {
		const initial = ref.manifest!.value;
		const plan = await prepare(ref, ctx);
		assert.equal(plan.source, source);
		assert.equal(plan.name, name);
		assert.equal(plan.board, board);
		assert.equal(plan.session, worker.session);
		assert.equal(plan.home, worker.workspace);
		assert.equal(plan.database, database);
		assert.equal(plan.query, query);
		assert.equal(plan.tool, tool.name);
		assert.deepEqual(plan.window, { from: now - 900000, to: now });
		assert.equal(await ref.mcpCurrent!({ id: plan.id }, ctx), true);
		assert.deepEqual(local.calls, []);
		const approve = () => ref.approveMcp!({ plan }, ctx);
		const results = await Promise.allSettled([approve(), approve()]);
		const delivered = results.filter((x) => x.status === "fulfilled");
		assert.equal(delivered.length, 1, JSON.stringify(results));
		await assert.rejects(approve());
		assert.deepEqual(local.calls, [
			{
				name: tool.name,
				arguments: {
					queries: [query],
					from: new Date(now - 900000).toISOString(),
					to: new Date(now).toISOString(),
					interval: 60000,
					raw_data: true,
					response_format: "timeseries",
					max_tokens: 2000,
					telemetry: { intent: "Review new database connection counts over a completed time window." },
				},
			},
		]);
		const result = delivered[0]!.value;
		assert.deepEqual(Object.keys(result), ["snapshot"]);
		const { snapshot } = result;
		assert.equal(snapshot.definition.binding, undefined);
		assert.doesNotMatch(
			JSON.stringify(snapshot),
			/metrics_explorer_url|app\.datadoghq\.com|JSON_DATA|fixture-project|database_id/,
		);
		assert.deepEqual(
			snapshot.frames.series[0]!.samples,
			counts.map((value, i) => ({ value, at: plan.window.from + i * 60000 })),
		);
		await assert.rejects(ref.shareOnce!({ id: plan.id, confirmation: plan.id }, ctx));
		await assert.rejects(ref.freeze!({ id: snapshot.id, request: "private" }, ctx));
		await assert.rejects(ref.poll!({ base: 1, original: snapshot.id }, ctx));
		assert.equal(await ref.capture!({ capture: snapshot.id }, ctx), null);
		assert.deepEqual(ref.manifest!.value, initial);
		assert.equal(worker.sections().size, 0);
	});
});

const shortCounts = [3, 1, 4, 1, 5, 9, 2, 6, 5, 0];
it("aligns ten reported minutes to the approved start, keeping zero and five trailing gaps", async () => {
	const count = local.calls.length;
	const { reply } = local.behavior;
	try {
		local.behavior.reply = async () => response(shortCounts);
		await onBoard(async (ref, ctx) => {
			const initial = ref.manifest!.value;
			const plan = await prepare(ref, ctx);
			const approve = () => ref.approveMcp!({ plan }, ctx);
			const { snapshot } = await approve();
			assert.deepEqual(snapshot.frames.coverage, plan.window);
			assert.deepEqual(
				snapshot.frames.series[0]!.samples,
				[...shortCounts, null, null, null, null, null].map((value, i) => ({
					at: plan.window.from + i * 60_000,
					value,
				})),
			);
			await assert.rejects(approve());
			await assert.rejects(ref.freeze!({ id: snapshot.id, request: "short-private" }, ctx));
			assert.equal(await ref.capture!({ capture: snapshot.id }, ctx), null);
			assert.deepEqual(ref.manifest!.value, initial);
		});
		assert.equal(local.calls.length, count + 1);
	} finally {
		local.behavior.reply = reply;
	}
});

it("accepts top-level MCP _meta but never returns or saves it, even on replay", async () => {
	const count = local.calls.length;
	const { reply } = local.behavior;
	try {
		local.behavior.reply = async () => ({
			...response(),
			_meta: { "fixture.invalid/private": { note: "private-marker" } },
		});
		await onBoard(async (ref, ctx) => {
			const initial = ref.manifest!.value;
			const plan = await prepare(ref, ctx);
			const approve = () => ref.approveMcp!({ plan }, ctx);
			const result = await approve();
			assert.deepEqual(Object.keys(result), ["snapshot"]);
			assert.deepEqual(
				result.snapshot.frames.series[0]!.samples.map((sample) => sample.value),
				counts,
			);
			assert.doesNotMatch(
				JSON.stringify(result),
				/_meta|fixture\.invalid|private-marker|metrics_explorer_url|JSON_DATA/,
			);
			await assert.rejects(approve());
			await assert.rejects(ref.freeze!({ id: result.snapshot.id, request: "private-meta" }, ctx));
			assert.equal(await ref.capture!({ capture: result.snapshot.id }, ctx), null);
			assert.deepEqual(ref.manifest!.value, initial);
		});
	} finally {
		local.behavior.reply = reply;
	}
	assert.equal(local.calls.length, count + 1);
});

it("rejects another person, denied, expired, edited and stale approvals without dispatch", async () => {
	const count = local.calls.length;
	const lee = await server.client(await person(server, { name: "Lee", in: [worker.workspace] }, context), context);
	await onBoard(async (ref, ctx) => {
		const request = () => prepare(ref, ctx);
		const denied = await request();
		await onBoard(async (peer, call) => {
			assert.ok(peer.approveMcp);
			await assert.rejects(peer.approveMcp({ plan: denied }, call));
			await assert.rejects(peer.revokeMcp!({ id: denied.id }, call));
		}, lee);
		await ref.revokeMcp!({ id: denied.id }, ctx);
		await assert.rejects(ref.approveMcp!({ plan: denied }, ctx));
		for (const edit of [
			{ source: other },
			{ database: "fixture-project:other" },
			{ query: "other" },
			{ fingerprint: "different" },
		]) {
			const plan = await request();
			await assert.rejects(ref.approveMcp!({ plan: { ...plan, ...edit } }, ctx));
		}
		const expired = await request();
		try {
			await writeFile(clock, String(expired.expiresAt + 1));
			await assert.rejects(ref.approveMcp!({ plan: expired }, ctx));
		} finally {
			await writeFile(clock, String(now));
		}
		const stale = await request();
		assert.ok((await ref.revise!({ base: stale.base, definition: ref.manifest!.value.definition }, ctx)).applied);
		await assert.rejects(ref.approveMcp!({ plan: stale }, ctx));
	});
	assert.equal(local.calls.length, count);
});

async function role(thing: ThingId | undefined, agent: boolean, role: "none" | "viewer" | "editor") {
	const by = { kind: "manual" } as const;
	const party = agent
		? ({ kind: "agent", session: worker.session } as const)
		: ({ kind: "person", person: ann.person } as const);
	await (
		await thingsStore(server.host, context)
	).setRole({ ...(thing && { thing }), workspace: worker.workspace, party, role, source: by, by }, context);
}

for (const permission of ["source Configure", "session Send"] as const) {
	it(`requires ${permission} and permanently invalidates a failed verification`, async () => {
		const count = local.calls.length;
		// Keep thing grants explicit so a workspace downgrade isolates Send.
		await role(board, false, "editor");
		await role(source, false, "editor");
		const target = permission === "session Send" ? undefined : source;
		await onBoard(async (ref, ctx) => {
			await ready(ref, ctx);
			const plan = await prepare(ref, ctx);
			try {
				await role(target, false, "viewer");
				assert.deepEqual(await ref.mcpSources!({}, ctx), []);
				await assert.rejects(prepare(ref, ctx));
				assert.equal(await ref.mcpCurrent!({ id: plan.id }, ctx), false);
			} finally {
				await role(target, false, "editor");
			}
			await ready(ref, ctx);
			assert.equal(await ref.mcpCurrent!({ id: plan.id }, ctx), false);
			await assert.rejects(ref.approveMcp!({ plan }, ctx));
		});
		assert.equal(local.calls.length, count);
	});
}

for (const cause of [
	"person edit",
	"person source",
	"session Send",
	"worker edit",
	"worker use",
	"revoke",
	"cancel",
] as const) {
	it(`drops an outstanding result: ${cause}`, async () => {
		const count = local.calls.length;
		const { reply } = local.behavior;
		const target =
			cause === "session Send" ? undefined : cause === "worker use" || cause === "person source" ? source : board;
		const agent = cause.startsWith("worker");
		const access = cause !== "revoke" && cause !== "cancel";
		try {
			await onBoard(async (ref, ctx) => {
				await ready(ref, ctx);
				const plan = await prepare(ref, ctx);
				const stop = new AbortController();
				const entered = Promise.withResolvers<{ cancelled: Promise<void> }>();
				const release = Promise.withResolvers<void>();
				local.behavior.reply = async (cancelled) => {
					entered.resolve({ cancelled });
					await Promise.race([release.promise, delay(2500, undefined, { ref: false })]);
					return response();
				};
				const result = Promise.allSettled([ref.approveMcp!({ plan }, withAbortSignal(stop.signal, ctx))]);
				try {
					const request = await Promise.race([
						entered.promise,
						delay(1800, null, { ref: false }),
						result.then(() => null),
					]);
					assert.ok(request, "waiting for MCP invocation");
					if (cause === "revoke") await ref.revokeMcp!({ id: plan.id }, ctx);
					else if (cause === "cancel") stop.abort();
					else await role(target, agent, cause === "worker use" ? "none" : "viewer");
					if (!access) {
						assert.equal(
							await Promise.race([request.cancelled, delay(1800, true, { ref: false })]),
							undefined,
							"MCP cancellation for the outstanding request ID",
						);
					}
				} finally {
					release.resolve();
				}
				const [outcome] = await result;
				assert.equal(outcome.status, "rejected");
				if (cause === "person edit")
					await until(ref.state, () => !ref.approveMcp, within("loss of board Edit", ctx));
				else await assert.rejects(ref.approveMcp!({ plan }, ctx));
			});
			await worker.host.root(async (ctx) => {
				const channel = await ctx.get(McpChannel, { session: worker.session });
				await until(channel.pending, (id) => id === null, within("the worker cleared its pending call", ctx));
			}, context);
			assert.equal(local.calls.length, count + 1);
		} finally {
			local.behavior.reply = reply;
			if (access) await role(target, agent, "editor");
			if (agent && target === source)
				await worker.held(source, (held) => held.granted.has("use"), within("restored source Use", context));
		}
	});
}

it("keeps the active approval alive when its status poll is cancelled", async () => {
	const count = local.calls.length;
	const { reply } = local.behavior;
	try {
		await onBoard(async (ref, ctx) => {
			await ready(ref, ctx);
			const plan = await prepare(ref, ctx);
			let cancelled = false;
			local.behavior.reply = async () => {
				const stop = new AbortController();
				const poll = ref.mcpCurrent!({ id: plan.id }, withAbortSignal(stop.signal, ctx));
				stop.abort();
				await assert.rejects(poll);
				cancelled = true;
				return response();
			};
			const result = await ref.approveMcp!({ plan }, ctx);
			assert.ok(cancelled);
			assert.ok(result.snapshot);
			assert.equal(await ref.mcpCurrent!({ id: plan.id }, ctx), true);
		});
		assert.equal(local.calls.length, count + 1);
	} finally {
		local.behavior.reply = reply;
	}
});

it("invalidates approval across reconnection and incompatible tool listings", async () => {
	const count = local.calls.length;
	await onBoard(async (ref, ctx) => {
		await ready(ref, ctx);
		const plan = await prepare(ref, ctx);
		await client.root(async (call) => {
			const mcp = await call.get(McpServerKind.contract, { workspace: worker.workspace, thing: source });
			try {
				local.behavior.tool = {
					...tool,
					inputSchema: { ...tool.inputSchema, required: [...tool.inputSchema.required, "unexpected"] },
				};
				await mcp.reconnect!(call);
				const deadline = AbortSignal.timeout(1800);
				while (!deadline.aborted && (await ref.mcpSources!({}, ctx)).length) await delay(10);
				assert.deepEqual(await ref.mcpSources!({}, ctx), [], "awaiting removal of incompatible listing");
				await assert.rejects(prepare(ref, ctx));
			} finally {
				local.behavior.tool = tool;
				await mcp.reconnect!(call);
			}
		}, context);
		await ready(ref, ctx);
		assert.equal(await ref.mcpCurrent!({ id: plan.id }, ctx), false);
		await assert.rejects(ref.approveMcp!({ plan }, ctx));
	});
	assert.equal(local.calls.length, count);
});

for (const [label, key, payload] of [
	["tool error", "mcpTool", { isError: true, content: [{ type: "text", text: "private fixture diagnostic" }] }],
	["RPC rejection", "mcpTool", rpcFailure],
	["malformed response", "mcpReply", { content: [{ type: "text", text: "private fixture diagnostic" }] }],
	["point count mismatch", "mcpReply", response(shortCounts.slice(0, 9), 10)],
	["no data", "mcpNoData", response(counts.map(() => null))],
] as const) {
	it(`reports only the fixed ${label} reason, without replay`, async () => {
		const count = local.calls.length;
		const { reply } = local.behavior;
		try {
			local.behavior.reply = async () => payload;
			await onBoard(async (ref, ctx) => {
				await ready(ref, ctx);
				const before = ref.manifest!.value;
				const plan = await prepare(ref, ctx);
				await assert.rejects(ref.approveMcp!({ plan }, ctx), (error) => {
					assert.ok(isChordError(error, "invalid"));
					assert.doesNotMatch(
						`${String(error)} ${JSON.stringify(error)}`,
						/private fixture diagnostic|metrics_explorer_url|fixture-project|JSON_DATA/,
					);
					assert.deepEqual(error.details, { message: { namespace: "regolith.strata", key, params: [] } });
					return true;
				});
				await assert.rejects(ref.approveMcp!({ plan }, ctx));
				assert.equal(await ref.mcpCurrent!({ id: plan.id }, ctx), false);
				assert.deepEqual(ref.manifest!.value, before);
			});
			assert.equal(local.calls.length, count + 1);
		} finally {
			local.behavior.reply = reply;
		}
	});
}

it("does not wake an offline worker, dispatch a pending plan or prompt a model", async () => {
	const count = local.calls.length;
	await onBoard(async (ref, ctx) => {
		await ready(ref, ctx);
		const plan = await prepare(ref, ctx);
		assert.equal(worker.sections().size, 0);
		await worker.close(context);
		assert.deepEqual(await ref.mcpSources!({}, ctx), []);
		await assert.rejects(prepare(ref, ctx));
		await assert.rejects(ref.approveMcp!({ plan }, ctx));
		assert.equal((await server.workers(context))[worker.session], undefined);
	});
	assert.equal(local.calls.length, count);
});
