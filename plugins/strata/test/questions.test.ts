// Use real session and board roles. No submission is made and no model is involved.
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	sessionOf,
	type PiRoamPrincipal,
	type Reference,
	type Ctx,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testServer, thingsStore, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { BoardKind, type BoardId } from "../contract.ts";

const folder = await pluginRepository("strata");
let server: TestServer;
before(async () => {
	server = await testServer({ plugins: [folder] }, context);
});
after(async () => {
	await server?.close(context);
});

it("records requests only for an authorized sender and recipient and accepts one answer from the named session", async () => {
	const ann = await owner(server, context);
	const ben = await person(server, { name: "Ben" }, context);
	const things = await thingsStore(server.host, context);
	const by = { kind: "person", person: ann.person } as const;
	const sessionWorkspace = (name: string) =>
		server.host.root(
			async (ctx) =>
				(
					await makeWorkspace(
						await ctx.get(Things, {}),
						SessionWorkspace,
						{ workspace: things.pi, name, input: { model: null, location: null }, by },
						ctx,
					)
				).workspace,
			context,
		);
	const workspace = await sessionWorkspace("Review");
	const session = sessionOf(workspace);
	const other = sessionOf(await sessionWorkspace("Second"));
	const thing = (await things.make(
		{ kind: BoardKind.name, workspace, name: "Evidence", input: {}, by },
		context,
	)) as BoardId;
	const run = <A>(
		principal: PiRoamPrincipal,
		fn: (ref: Reference<typeof BoardKind.contract>, ctx: Ctx<PiRoamPrincipal>) => Promise<A>,
	) =>
		server.host.root(async (ctx) => fn(await ctx.get(BoardKind.contract, { workspace, thing }), ctx), context, {
			principal,
		});
	const manual = { kind: "manual" } as const;
	const change = (
		party: { kind: "person"; person: typeof ben.person } | { kind: "agent"; session: typeof session },
		role: "participant" | "viewer",
	) => things.setRole({ workspace, thing, party, role, source: manual, by: manual }, context);
	await change({ kind: "person", person: ben.person }, "participant");
	await change({ kind: "agent", session: other }, "participant");
	const { capture, thread } = await run(ann, async (ref, ctx) => {
		const capture = ref.manifest!.value.latest!;
		const anchor = (await ref.review!({ capture }, ctx))!.anchors[0]!.id;
		const { id: thread } = await ref.comment!({ capture, anchor, text: "Which operation?", request: "q" }, ctx);
		return { capture, thread };
	});
	const ask = { capture, thread, session, request: "invite", refresh: true };
	await run(ben, async (ref, ctx) => assert.rejects(ref.ask!(ask, ctx), { code: "forbidden" }));
	const question = await run(ann, async (ref, ctx) => {
		const receipt = await ref.ask!(ask, ctx);
		assert.deepEqual(await ref.ask!(ask, ctx), receipt);
		const review = await ref.review!({ capture }, ctx);
		assert.equal(review?.questions?.length, 1);
		assert.equal(review?.questions?.[0]?.comment, review?.threads[0]?.comments[0]?.id);
		assert.equal(review?.questions?.[0]?.refresh, true);
		return receipt.id;
	});
	const reply = { capture, thread, question, text: "Payment", request: "answer" };
	await run(ann, async (ref, ctx) => assert.rejects(ref.reply!(reply, ctx), { code: "forbidden" }));
	await run({ kind: "worker", session: other }, async (ref, ctx) => {
		assert.equal(ref.ask, undefined);
		await assert.rejects(ref.reply!(reply, ctx), { code: "forbidden" });
	});
	const party = { kind: "agent", session } as const;
	await change(party, "viewer");
	await run(ann, async (ref, ctx) => assert.rejects(ref.ask!(ask, ctx), { code: "forbidden" }));
	await run({ kind: "worker", session }, async (ref) => {
		assert.equal(ref.reply, undefined);
	});
	await change(party, "participant");
	await run({ kind: "worker", session }, async (ref, ctx) => {
		await ref.resolve!({ capture, thread, resolved: true }, ctx);
		await assert.rejects(ref.reply!(reply, ctx), /closedThread/);
		await ref.resolve!({ capture, thread, resolved: false }, ctx);
		const result = await ref.reply!(reply, ctx);
		assert.deepEqual(await ref.reply!(reply, ctx), result);
		await assert.rejects(ref.reply!({ ...reply, request: "duplicate" }, ctx), { code: "forbidden" });
		const review = await ref.review!({ capture }, ctx);
		assert.equal(review?.questions?.[0]?.answer, result.id);
		assert.equal(review?.threads[0]?.comments.length, 2);
	});
});
