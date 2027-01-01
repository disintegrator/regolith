// Exercise the worker principal directly. The harness requires a faux provider; no conversation or model runs.
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type ThingId, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	type TestServer,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { getThingWith } from "@earendil-works/pi-roam/v1/worker/harness";
import { pluginRepository } from "../../../shared/testing.ts";
import { BoardKind } from "../contract.ts";
import { type Approval, authorize } from "../source/proof.ts";
import { fixture } from "./source-fixture.ts";

const repository = await pluginRepository("strata");
let server: TestServer;
let worker: TestHarness;
let local: Awaited<ReturnType<typeof fixture>>;
let grant: Approval;

before(async () => {
	server = await testServer({ plugins: [repository, TEST_MODEL_PROVIDER], recording: "none" }, context);
	worker = await testHarness(server, { plugins: [] }, context);
	local = await fixture();
	const by = { kind: "person", person: (await owner(server, context)).person } as const;
	const workspace = worker.workspace;
	grant = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const { thing: board } = await makeThing(things, BoardKind, { workspace, by, name: "Trial", input: {} }, ctx);
		const { thing: source } = await makeThing(
			things,
			McpServerKind,
			{
				workspace,
				by,
				name: "Counts",
				input: { transport: { kind: "http", url: local.url } },
			},
			ctx,
		);
		return {
			session: worker.session,
			board,
			source,
			revision: 1,
			seconds: 3,
			readOnly: true,
			expiresAt: 100,
			revoked: new AbortController().signal,
		};
	}, context);
});
after(async () => {
	try {
		await worker?.close(context);
	} finally {
		try {
			await server?.close(context);
		} finally {
			await local?.close();
		}
	}
});

const now = () => 50;
const run = (read: ReturnType<typeof authorize>, input: unknown = { seconds: 3 }) =>
	worker.host.root((ctx) => read(ctx, input), within("the worker's read", context));
const refused = /Source read refused/;

it("calls the exact reviewed operation once under worker Edit and Use without asking a model", async () => {
	const read = authorize(grant, now);
	assert.deepEqual(await run(read), [0, 2, 4]);
	await assert.rejects(run(read), refused);
	assert.deepEqual(local.calls, [{ name: "read_counts_v1", arguments: { seconds: 3 } }]);
	assert.equal(worker.sections().size, 0);
});

it("exposes tool schemas but no read-only annotation through Pi's Use tick", async () => {
	await worker.host.root(async (ctx) => {
		const source = await getThingWith(McpServerKind, grant.source, "use", ctx);
		const tools = await until(source.tools, (listed) => listed.length > 0, within("the fixture's tool listing", ctx));
		const { tool } = local.behavior;
		assert.equal(tool.annotations.readOnlyHint, true);
		assert.deepEqual(source.inputSchemas.value[tool.name], tool.inputSchema);
		assert.deepEqual(source.outputSchemas.value[tool.name], tool.outputSchema);
		assert.equal(Object.hasOwn(tools[0]!, "annotations"), false);
	}, context);
});

it("requires separate, current, read-only approval and exact arguments even for an editor", async () => {
	const before = local.calls.length;
	for (const denied of [
		undefined,
		{ ...grant, readOnly: false },
		{ ...grant, session: ids.session("another") },
		{ ...grant, expiresAt: now() },
		{ ...grant, revision: 2 },
		{ ...grant, revoked: AbortSignal.abort() },
	])
		await assert.rejects(run(authorize(denied, now)), refused);
	for (const input of [{ seconds: 4 }, { seconds: 3, extra: true }, { seconds: "3" }])
		await assert.rejects(run(authorize(grant, now), input), refused);
	await assert.rejects(run(authorize({ ...grant, seconds: 61 }, now), { seconds: 61 }), refused);
	const person = await server.client(await owner(server, context), context);
	await assert.rejects(
		person.root((ctx) => authorize(grant, now)(ctx, { seconds: 3 }), context),
		refused,
	);
	assert.equal(local.calls.length, before);
});

it("fails closed on tool or schema drift before sending arguments", async () => {
	const before = local.calls.length;
	const { tool } = local.behavior;
	try {
		for (const changed of [
			{ ...tool, name: "read_counts_v2" },
			{ ...tool, inputSchema: { ...tool.inputSchema, additionalProperties: true } },
			{ ...tool, outputSchema: { ...tool.outputSchema, required: [] } },
		]) {
			local.behavior.tool = changed;
			await assert.rejects(run(authorize(grant, now)), refused);
		}
		assert.equal(local.calls.length, before);
	} finally {
		local.behavior.tool = tool;
	}
});

async function role(thing: ThingId, role: "viewer" | "none" | "editor") {
	const store = await thingsStore(server.host, context);
	const by = { kind: "person", person: (await owner(server, context)).person } as const;
	await store.setRole(
		{ workspace: worker.workspace, party: { kind: "agent", session: worker.session }, thing, role, source: by, by },
		context,
	);
}

for (const target of ["board", "source"] as const) {
	it(`refuses loss of ${target} access during and before a call`, async () => {
		const before = local.calls.length;
		const { reply } = local.behavior;
		local.behavior.reply = async (seconds) => {
			await role(grant[target], target === "board" ? "viewer" : "none");
			return reply(seconds);
		};
		try {
			await assert.rejects(run(authorize(grant, now)), refused);
			await assert.rejects(run(authorize(grant, now)), refused);
			assert.equal(local.calls.length, before + 1);
		} finally {
			local.behavior.reply = reply;
			await role(grant[target], "editor");
		}
	});
}

it("drops expired, revoked and cancelled results", async () => {
	const before = local.calls.length;
	const { reply } = local.behavior;
	try {
		let time = now();
		local.behavior.reply = (seconds) => {
			time = grant.expiresAt;
			return reply(seconds);
		};
		await assert.rejects(run(authorize(grant, () => time)), refused);
		const revoke = new AbortController();
		local.behavior.reply = (seconds) => {
			revoke.abort();
			return reply(seconds);
		};
		await assert.rejects(run(authorize({ ...grant, revoked: revoke.signal }, now)), refused);
		const stop = new AbortController();
		local.behavior.reply = (seconds) => {
			stop.abort(new Error("Cancelled"));
			return reply(seconds);
		};
		await assert.rejects(
			worker.host.root(
				(ctx) => authorize(grant, now)(ctx, { seconds: 3 }, withAbortSignal(stop.signal, ctx)),
				context,
			),
			/Cancelled/,
		);
		assert.equal(local.calls.length, before + 3);
	} finally {
		local.behavior.reply = reply;
	}
});

it("refuses errors, oversized, malformed and incomplete replies without forwarding their content", async () => {
	const before = local.calls.length;
	const { reply } = local.behavior;
	try {
		for (const result of [
			{ isError: true, structuredContent: { counts: [0, 2, 4] } },
			{ structuredContent: { counts: [0, 2, 4], extra: true } },
			{ structuredContent: { counts: [0, -1, 2] } },
			{ structuredContent: { counts: [0, 2] } },
		]) {
			local.behavior.reply = async () => ({ content: [], ...result });
			await assert.rejects(run(authorize(grant, now)), refused);
		}
		// Valid fields and sample count, rejected only for the encoded byte length.
		local.behavior.reply = async () => ({
			content: [],
			structuredContent: { counts: Array.from({ length: 60 }, () => 1_000_000) },
		});
		await assert.rejects(run(authorize({ ...grant, seconds: 60 }, now), { seconds: 60 }), refused);
		assert.equal(local.calls.length, before + 5);
	} finally {
		local.behavior.reply = reply;
	}
});
