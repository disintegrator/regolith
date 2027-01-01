import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until, Workspace } from "@earendil-works/pi-roam/v1";
import { ids, kindServer, type KindServer, within } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { checkout, demo } from "../checkout.ts";
import { BoardKind } from "../contract.ts";
import { strataPlugin } from "../plugin.ts";
import { server } from "../server.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
let k: KindServer<typeof BoardKind>;
let now: number;
beforeEach(async () => {
	now = Date.UTC(2026, 11, 9);
	k = await kindServer({ name: strataPlugin.name, root, server: server(Effect.sync(() => now)) }, BoardKind, context);
});
afterEach(() => k?.close());

it("limits each rung to its board ticks and persists the default investigation across reload", async () => {
	const ann = await k.person("Ann");
	const thing = await k.thingIn(k.pi);
	const party = { kind: "person", person: ann.person } as const;
	await k.role(k.pi, thing, party, "viewer");
	const id = await k.holding(ann, k.pi, thing, async (ref, ctx) => {
		assert.equal(ref.mark, undefined);
		assert.equal(ref.rerun, undefined);
		assert.equal(ref.resolve, undefined);
		const manifest = ref.manifest!.value;
		assert.ok(manifest.latest);
		const capture = manifest.latest;
		assert.equal(manifest.captures.length, 1);
		assert.ok(!JSON.stringify(manifest).includes("samples"));
		assert.equal((await ref.review!({ capture }, ctx))?.anchors[0]?.author.kind, "example");
		assert.equal(await ref.capture!({ capture: "gone" }, ctx), null);
		return capture;
	});
	await k.reload();
	await k.role(k.pi, thing, party, "participant");
	await k.holding(ann, k.pi, thing, async (ref, ctx) => {
		assert.ok(ref.mark && ref.comment && ref.reply && ref.resolve);
		assert.equal(ref.pin, undefined);
		assert.equal(ref.revise, undefined);
		assert.equal(ref.rerun, undefined);
		assert.deepEqual((await ref.capture!({ capture: id }, ctx))?.frames, checkout(demo().definition, false));
	});
});

it("uses CAS for layout edits; only rerun reads a correction and old evidence stays frozen", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const { latest, definition } = ref.manifest!.value;
		assert.ok(latest);
		const old = await ref.capture!({ capture: latest }, ctx);
		assert.ok(old);
		const first = definition.panels[0]!;
		await assert.rejects(
			ref.revise!({ base: 1, definition: { ...definition, panels: [first, first] } }, ctx),
			/unique/,
		);
		const edited = { ...definition, panels: definition.panels.toReversed() };
		const results = await Promise.all(
			[edited, definition].map((definition) => ref.revise!({ definition, base: 1 }, ctx)),
		);
		assert.equal(results.filter((r) => r.applied).length, 1);
		const winner = results.find((r) => r.applied)!;
		assert.deepEqual(
			results.find((r) => !r.applied),
			{ ...winner, applied: false },
		);
		assert.equal(winner.revision, 2);
		await assert.rejects(ref.rerun!({ base: 1 }, ctx), /staleRevision/);
		const { id } = await ref.rerun!({ base: 2 }, ctx);
		assert.notEqual(id, latest);
		await until(ref.manifest!, (m) => m.latest === id, within("rerun", ctx));
		const data = await ref.capture!({ capture: id }, ctx);
		assert.deepEqual(data?.definition, winner.definition);
		assert.equal(data?.revision, 2);
		assert.equal(data?.frames.logs.length, old.frames.logs.length + 1);
		assert.deepEqual(await ref.review!({ capture: id }, ctx), { anchors: [], threads: [] });
		assert.deepEqual(await ref.capture!({ capture: latest }, ctx), old);
	});
});

it("keeps supplied evidence distinct, rejects a binding with frames and derives authors from the maker", async () => {
	const ann = await k.person("Ann");
	const { definition, marks } = demo();
	const frames = { ...checkout(definition, false), version: "my-snapshot", events: [] };
	await assert.rejects(k.thingIn(k.pi, "Mixed", { publication: { definition, frames } }), /either bounded frames/);
	const { binding: _, ...snapshot } = definition;
	const thing = await k.host.root(
		async (ctx) => {
			const workspace = await ctx.get(Workspace, { workspace: k.pi });
			await until(workspace.state, () => !!workspace.makeThing, within("editor can publish", ctx));
			return (
				await workspace.makeThing!(
					{
						kind: BoardKind.name,
						name: "Supplied",
						input: { publication: { definition: snapshot, frames, marks: marks! } },
					},
					ctx,
				)
			).thing;
		},
		context,
		{ principal: ann },
	);
	await k.holding(ann, k.pi, thing, async (ref, ctx) => {
		const capture = ref.manifest!.value.latest!;
		assert.deepEqual((await ref.capture!({ capture }, ctx))?.frames, frames);
		assert.deepEqual((await ref.review!({ capture }, ctx))?.anchors[0]?.author, {
			kind: "person",
			person: ann.person,
			name: "Ann",
		});
		await assert.rejects(ref.rerun!({ base: 1 }, ctx), /noTemplate/);
	});
});

it("answers two questions in reverse order, scopes retries to their author and validates citations against the frozen capture", async () => {
	const session = ids.session("01900000-0000-7000-8000-000000000001");
	const workspace = await k.workspace(session);
	const ann = await k.person("Ann", workspace);
	const board = await k.thingIn(workspace);
	await k.holding(ann, workspace, board, async (ref, ctx) => {
		const capture = ref.manifest!.value.latest!;
		const before = await ref.capture!({ capture }, ctx);
		const mark = { focus: { selection: { span: "payment" } } };
		const input = { capture, mark, request: "constructor" };
		await assert.rejects(ref.mark!({ ...input, mark: { focus: { selection: { span: "missing" } } } }, ctx));
		const [a, b] = await Promise.all([ref.mark!(input, ctx), ref.mark!(input, ctx)]);
		assert.deepEqual(a, b);
		await assert.rejects(ref.mark!({ ...input, mark: { ...mark, note: "other" } }, ctx), /requestConflict/);
		const anchor = a.id;
		const first = await ref.comment!({ capture, anchor, text: "When?", request: "q1" }, ctx);
		const second = await ref.comment!({ capture, anchor, text: "Who?", request: "q2" }, ctx);
		const { id: other } = await ref.rerun!({ base: 1 }, ctx);
		const foreign = await ref.mark!({ ...input, capture: other, request: "other" }, ctx);
		await k.holding({ kind: "worker", session }, workspace, board, async (agent, call) => {
			const citation = await agent.mark!(input, call);
			assert.notEqual(citation.id, anchor);
			const answer = { capture, thread: second.id, text: "Payment", request: "r2", citations: [citation.id] };
			await assert.rejects(agent.reply!({ ...answer, citations: [foreign.id] }, call), /noTarget/);
			const receipt = await agent.reply!(answer, call);
			assert.deepEqual(await agent.reply!(answer, call), receipt);
			await agent.reply!({ ...answer, thread: first.id, text: "14:05", request: "r1" }, call);
		});
		const resolved = { capture, thread: second.id, resolved: true };
		await ref.resolve!(resolved, ctx);
		const review = await ref.review!({ capture }, ctx);
		assert.equal(review?.anchors.length, 4);
		assert.deepEqual(
			review?.threads.map((t) => [t.resolved, ...t.comments.map((c) => c.text)]),
			[
				[false, "When?", "14:05"],
				[true, "Who?", "Payment"],
			],
		);
		assert.deepEqual(review?.threads[0]?.comments[1]?.author, { kind: "agent", session });
		await ref.resolve!({ ...resolved, resolved: false }, ctx);
		assert.equal((await ref.review!({ capture }, ctx))?.threads[1]?.resolved, false);
		assert.deepEqual(await ref.capture!({ capture }, ctx), before);
	});
});

it("never renews by reference, purges receipts on expiry and uses original creation time on unpin", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const capture = ref.manifest!.value.latest!;
		const { id } = await ref.rerun!({ base: 1 }, ctx);
		await ref.pin!({ capture: id, pinned: true }, ctx);
		const week = 7 * 86400000;
		now += week - 1;
		const mark = { focus: { selection: { span: "payment" } } };
		const added = await ref.mark!({ capture, mark, request: "key" }, ctx);
		assert.ok(await ref.capture!({ capture }, ctx));
		now++;
		await assert.rejects(ref.pin!({ capture, pinned: true }, ctx), /unavailable/);
		assert.equal(await ref.review!({ capture }, ctx), null);
		assert.equal(await ref.capture!({ capture }, ctx), null);
		assert.ok(await ref.capture!({ capture: id }, ctx));
		const newMark = await ref.mark!({ capture: id, mark, request: "key" }, ctx);
		assert.notEqual(newMark.id, added.id);
		await ref.pin!({ capture: id, pinned: false }, ctx);
		await until(
			ref.manifest!,
			(m) => m.latest === null && m.captures.length === 0,
			within("both captures expired", ctx),
		);
		assert.equal(await ref.capture!({ capture: id }, ctx), null);
	});
});

it("sweeps expired boards at startup without a data read", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	now += 7 * 86400000;
	await k.reload();
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		await until(ref.manifest!, (m) => m.latest === null, within("startup sweep", ctx));
		assert.deepEqual(ref.manifest!.value.captures, []);
	});
});

it("refuses overflow instead of evicting evidence and frees capacity after expiry", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const capture = ref.manifest!.value.latest!;
		await ref.pin!({ capture, pinned: true }, ctx);
		for (let i = 1; i < 16; i++) await ref.rerun!({ base: 1 }, ctx);
		await assert.rejects(ref.rerun!({ base: 1 }, ctx), /fullBoard/);
		now += 7 * 86400000;
		const { id } = await ref.rerun!({ base: 1 }, ctx);
		await until(ref.manifest!, (m) => m.latest === id, within("space for another capture", ctx));
		assert.deepEqual(
			ref.manifest!.value.captures.map((c) => c.id),
			[capture, id],
		);
	});
});
