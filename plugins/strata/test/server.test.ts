import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until, Workspace } from "@earendil-works/pi-roam/v1";
import { ids, kindServer, type KindServer, within } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { checkout, demo } from "../checkout.ts";
import { BoardKind } from "../contract.ts";
import { strataPlugin } from "../plugin.ts";
import { server } from "../server-factory.ts";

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
		assert.equal(ref.supply, undefined);
		assert.equal(ref.resolve, undefined);
		const manifest = ref.manifest!.value;
		assert.ok(manifest.latest);
		const capture = manifest.latest;
		assert.equal(manifest.captures.length, 1);
		assert.equal(manifest.dashboard, undefined);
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
		assert.equal(ref.supply, undefined);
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
		const newMark = await ref.mark!({ capture: id, mark, request: "key" }, ctx);
		assert.notEqual(newMark.id, added.id);
		assert.deepEqual(await ref.mark!({ capture: id, mark, request: "key" }, ctx), newMark);
		await assert.rejects(ref.pin!({ capture, pinned: true }, ctx), /unavailable/);
		assert.equal(await ref.review!({ capture }, ctx), null);
		assert.equal(await ref.capture!({ capture }, ctx), null);
		assert.ok(await ref.capture!({ capture: id }, ctx));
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

it("starts templates empty, follows complete steps and freezes exactly the version shown", async () => {
	const ann = await k.person("Ann");
	const { definition: template } = demo();
	const { binding: _, ...unbound } = template;
	await assert.rejects(k.thingIn(k.pi, "Unbound", { template: unbound }));
	await assert.rejects(k.thingIn(k.pi, "Mixed", { template, publication: demo() }), /not both/);
	const board = await k.thingIn(k.pi, "Template", { template });
	const request = "save";
	const saved = await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const initial = ref.manifest!.value;
		assert.deepEqual(initial, {
			dashboard: true,
			supplyGeneration: 0,
			definition: template,
			revision: 1,
			captures: [],
			latest: null,
		});
		const end = now;
		now += 8000;
		const input = { base: 1, service: "search", region: "central" };
		const { id, snapshot } = await ref.poll!(input, ctx);
		assert.ok(snapshot);
		assert.equal(snapshot.definition.scope.service, "search");
		assert.equal(snapshot.definition.scope.region, "central");
		assert.equal(snapshot.definition.scope.window.to, end);
		assert.equal(await ref.capture!({ capture: id }, ctx), null);
		assert.deepEqual(await ref.poll!({ ...input, known: id }, ctx), { id, snapshot: null });
		now += 2000;
		const newer = await ref.poll!({ ...input, known: id }, ctx);
		assert.notEqual(newer.id, id);
		assert.equal(newer.snapshot?.definition.scope.window.to, end + 10000);
		assert.equal(ref.manifest!.value.latest, null);
		await assert.rejects(ref.freeze!({ id, request, mark: { focus: { selection: { span: "missing" } } } }, ctx));
		assert.equal(await ref.capture!({ capture: id }, ctx), null);
		const mark = { focus: { selection: { span: "payment" } } };
		const args = { id, mark, request };
		const [receipt, retry] = await Promise.all([ref.freeze!(args, ctx), ref.freeze!(args, ctx)]);
		assert.deepEqual(receipt, retry);
		assert.ok(receipt.anchor);
		assert.equal(receipt.id, id);
		assert.deepEqual(await ref.capture!({ capture: id }, ctx), snapshot);
		assert.deepEqual(
			(await ref.review!({ capture: id }, ctx))?.anchors.map((a) => a.id),
			[receipt.anchor],
		);
		assert.deepEqual(await ref.freeze!({ id, request: "reuse" }, ctx), { id });
		await assert.rejects(ref.freeze!({ id, request }, ctx), /requestConflict/);
		await until(ref.manifest!, (m) => m.latest === id, within("saved preview", ctx));
		assert.equal(ref.manifest!.value.captures.length, 1);
		assert.deepEqual(ref.manifest!.value.definition, template);
		assert.equal(ref.manifest!.value.dashboard, true);
		assert.equal(ref.manifest!.value.captures[0]?.createdAt, snapshot.createdAt);
		assert.equal(ref.manifest!.value.captures[0]?.revision, snapshot.revision);
		return { args, receipt, newer: newer.id };
	});
	await k.reload();
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		assert.deepEqual(await ref.freeze!(saved.args, ctx), saved.receipt);
		await assert.rejects(ref.freeze!({ id: saved.newer, request: "lost" }, ctx), /previewGone/);
	});
});

it("repeats only an explicit original, even after a revision, and never renews an expired original", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const { definition, latest } = ref.manifest!.value;
		const original = latest!;
		const fixed = await ref.poll!({ base: 1, window: definition.scope.window }, ctx);
		assert.deepEqual(fixed.snapshot?.frames, checkout(definition, false));
		const updated = { ...definition, scope: { ...definition.scope, service: "search" } };
		await ref.revise!({ base: 1, definition: updated }, ctx);
		await assert.rejects(ref.freeze!({ id: fixed.id, request: "stale" }, ctx), /staleRevision/);
		await assert.rejects(ref.poll!({ base: 1 }, ctx), /staleRevision/);
		await assert.rejects(ref.poll!({ base: 2, original, region: "other" }, ctx), /overrides/);
		await assert.rejects(ref.poll!({ base: 2, original: "missing" }, ctx), /unavailable/);
		now += 7 * 86400000 - 1;
		const late = await ref.poll!({ base: 2, original }, ctx);
		assert.deepEqual(late.snapshot?.definition, definition);
		assert.equal(late.snapshot?.revision, 1);
		assert.deepEqual(late.snapshot?.frames, checkout(definition, true));
		const { id } = await ref.freeze!({ id: late.id, request: "correction" }, ctx);
		assert.deepEqual(await ref.capture!({ capture: id }, ctx), late.snapshot);
		assert.deepEqual((await ref.capture!({ capture: original }, ctx))?.frames, fixed.snapshot?.frames);
		now++;
		await assert.rejects(ref.poll!({ base: 2, original }, ctx), /unavailable/);
		assert.equal(await ref.capture!({ capture: original }, ctx), null);
		assert.deepEqual(await ref.capture!({ capture: id }, ctx), late.snapshot);
	});
});

it("requires a personal read on the right board, a current discuss tick and a live preview", async () => {
	const ann = await k.person("Ann");
	const ben = await k.person("Ben");
	const board = await k.thingIn(k.pi);
	const other = await k.thingIn(k.pi);
	const version = await k.holding(ann, k.pi, board, async (ref, ctx) => (await ref.poll!({ base: 1 }, ctx)).id);
	const save = { id: version, request: "save" };
	await k.holding(ann, k.pi, other, async (ref, ctx) => {
		await assert.rejects(ref.freeze!(save, ctx), /previewGone/);
		assert.notEqual((await ref.poll!({ base: 1 }, ctx)).id, version);
	});
	const party = { kind: "person", person: ben.person } as const;
	await k.role(k.pi, board, party, "participant");
	await k.holding(ben, k.pi, board, async (ref, ctx) => {
		await assert.rejects(ref.freeze!(save, ctx), /previewGone/);
		assert.equal((await ref.poll!({ base: 1 }, ctx)).id, version);
	});
	await k.role(k.pi, board, party, "viewer");
	const viewer = await k.granted(ben, k.pi, board);
	assert.ok(viewer.includes("poll"));
	assert.ok(!viewer.includes("freeze"));
	await k.role(k.pi, board, party, "none");
	await assert.rejects(k.granted(ben, k.pi, board), { code: "forbidden" });
	now += 300000;
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		await assert.rejects(ref.freeze!(save, ctx), /previewGone/);
		assert.equal(await ref.capture!({ capture: version }, ctx), null);
	});
});

for (const request of ["fresh", "reused"])
	it(`accepts ${request} mark and freeze keys as the first operation after unrelated expiry`, async () => {
		const ann = await k.person("Ann");
		for (const freeze of [false, true]) {
			const board = await k.thingIn(k.pi);
			await k.holding(ann, k.pi, board, async (ref, ctx) => {
				const capture = ref.manifest!.value.latest!;
				const mark = { focus: { selection: { span: "payment" } } };
				const first = await ref.mark!({ capture, mark, request: "reused" }, ctx);
				now += 7 * 86400000 - 1;
				const { id } = await ref.poll!({ base: 1 }, ctx);
				await ref.freeze!({ id, request: "save" }, ctx);
				now++;
				const write = () =>
					freeze ? ref.freeze!({ id, request }, ctx) : ref.mark!({ capture: id, mark, request }, ctx);
				const receipt = await write();
				assert.notEqual(receipt.id, first.id);
				assert.deepEqual(await write(), receipt);
				assert.equal(await ref.review!({ capture }, ctx), null);
				assert.equal((await ref.review!({ capture: id }, ctx))?.anchors.length, freeze ? 0 : 1);
			});
		}
	});

it("replays a reply receipt after resolution but refuses new replies until reopened", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const capture = ref.manifest!.value.latest!;
		const anchor = (await ref.review!({ capture }, ctx))!.anchors[0]!.id;
		const { id: thread } = await ref.comment!({ capture, anchor, text: "When?", request: "q" }, ctx);
		const reply = { capture, thread, text: "14:05", request: "r" };
		const receipt = await ref.reply!(reply, ctx);
		await ref.resolve!({ capture, thread, resolved: true }, ctx);
		assert.deepEqual(await ref.reply!(reply, ctx), receipt);
		const followup = { ...reply, text: "14:05 UTC", request: "follow" };
		await assert.rejects(ref.reply!(followup, ctx), /closedThread/);
		assert.equal((await ref.review!({ capture }, ctx))?.threads[0]?.comments.length, 2);
		await ref.resolve!({ capture, thread, resolved: false }, ctx);
		await ref.reply!(followup, ctx);
	});
});

it("appends only compatible supplied evidence and keeps prior receipts and anchors across revisions", async () => {
	const ann = await k.person("Ann");
	const { definition: bound } = demo();
	const { binding: _, ...definition } = bound;
	const frames = checkout(bound, false);
	const board = await k.thingIn(k.pi, "Snapshots", { publication: { definition, frames } });
	const mark = { focus: { selection: { span: "payment" } }, note: "Check the child" };
	const updates = { ...checkout(bound, true), version: "second" };
	const input = { base: 1, supplyGeneration: 0, frames: updates, marks: [mark], request: "replace" };
	const receipt = await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const capture = ref.manifest!.value.latest!;
		const prior = { capture, mark, request: "prior" };
		const oldAnchor = await ref.mark!(prior, ctx);
		const oldReview = await ref.review!({ capture }, ctx);
		await assert.rejects(ref.supply!({ ...input, request: "prior" }, ctx), /requestConflict/);
		await assert.rejects(
			ref.supply!(
				{ ...input, frames: { ...updates, coverage: { ...updates.coverage, to: updates.coverage.from } } },
				ctx,
			),
			/Coverage/,
		);
		await assert.rejects(
			ref.supply!({ ...input, marks: [{ focus: { selection: { span: "gone" } } }] }, ctx),
			/Span not in/,
		);
		const logs = Array.from({ length: 300 }, (_, i) => ({
			...updates.logs[0]!,
			id: `event-${i}`,
			message: "x".repeat(2000),
		}));
		await assert.rejects(ref.supply!({ ...input, frames: { ...updates, logs } }, ctx), /512 KiB/);
		const [saved, retry] = await Promise.all([ref.supply!(input, ctx), ref.supply!(input, ctx)]);
		assert.deepEqual(saved, retry);
		await until(ref.manifest!, (m) => m.latest === saved.id, within("appended evidence", ctx));
		assert.equal(ref.manifest!.value.captures.length, 2);
		assert.deepEqual((await ref.capture!({ capture }, ctx))?.frames, frames);
		assert.deepEqual(await ref.mark!(prior, ctx), oldAnchor);
		assert.deepEqual(await ref.review!({ capture }, ctx), oldReview);
		const second = await ref.capture!({ capture: saved.id }, ctx);
		assert.deepEqual(second?.frames, updates);
		assert.deepEqual(second?.definition, definition);
		const added = (await ref.review!({ capture: saved.id }, ctx))!.anchors[0]!;
		assert.notEqual(added.id, oldAnchor.id);
		assert.deepEqual(added.author, { kind: "person", person: ann.person, name: "Ann" });
		await ref.revise!({ base: 1, definition: bound }, ctx);
		await assert.rejects(ref.supply!({ ...input, request: "stale" }, ctx), /staleRevision/);
		await assert.rejects(ref.supply!({ ...input, request: "new", base: 2 }, ctx), /unbound/);
		await assert.rejects(ref.supply!({ ...input, base: 2 }, ctx), /requestConflict/);
		await assert.rejects(ref.supply!({ ...input, frames }, ctx), /requestConflict/);
		return saved;
	});
	await k.reload();
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		assert.deepEqual(await ref.supply!(input, ctx), receipt);
		assert.equal(ref.manifest!.value.captures.length, 2);
	});
});

for (const sweep of [false, true])
	it(`does not republish supplied data on a delayed retry ${sweep ? "after a startup sweep" : "on the first write at expiry"}`, async () => {
		const ann = await k.person("Ann");
		const { definition: source } = demo();
		const { binding: _, ...definition } = source;
		const frames = checkout(source, false);
		const board = await k.thingIn(k.pi, "Snapshot sequence", { publication: { definition, frames } });
		const request = { base: 1, supplyGeneration: 0, frames, request: "append" };
		const id = await k.holding(ann, k.pi, board, async (ref, ctx) => {
			const receipt = await ref.supply!(request, ctx);
			await assert.rejects(ref.supply!({ ...request, request: "concurrent" }, ctx), /staleSupply/);
			assert.deepEqual(await ref.supply!(request, ctx), receipt);
			return receipt.id;
		});
		now += 7 * 86400000;
		if (sweep) await k.reload();
		await k.holding(ann, k.pi, board, async (ref, ctx) => {
			if (sweep) await until(ref.manifest!, (m) => !m.latest, within("expired evidence after sweep", ctx));
			await assert.rejects(ref.supply!(request, ctx), /staleSupply/);
			assert.equal(await ref.capture!({ capture: id }, ctx), null);
			const empty = await until(ref.manifest!, (m) => !m.latest, within("no new publication", ctx));
			assert.equal(empty.supplyGeneration, 1);
			assert.equal(empty.captures.length, 0);
			const next = await ref.supply!(
				{ ...request, supplyGeneration: empty.supplyGeneration, request: "fresh" },
				ctx,
			);
			assert.notEqual(next.id, id);
			await until(ref.manifest!, (m) => m.supplyGeneration === 2, within("a separately approved publication", ctx));
			await assert.rejects(ref.supply!(request, ctx), /staleSupply/);
		});
	});
