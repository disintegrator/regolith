import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { ids, kindServer, type KindServer, within } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { fromRoam, runRoam } from "../../../shared/roam.ts";
import { createOnce, OnceAccess } from "../once.ts";
import { BoardKind, BoardKindV1 } from "../contract.ts";
import type { Interval } from "../model.ts";
import { strataPlugin } from "../plugin.ts";
import { server } from "../server-factory.ts";
import { limits } from "../source/limits.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const counts = Array.from({ length: limits.buckets }, (_, i) => 41 + i);
const calls: Interval[] = [];
let k: KindServer<typeof BoardKind>;
let now: number;
let reply: (signal: AbortSignal) => Promise<number[]>;
beforeEach(async () => {
	now = Date.UTC(2026, 11, 9);
	calls.length = 0;
	reply = () => Promise.resolve([...counts]);
	const facet = server(
		Effect.sync(() => now),
		(window, signal) => {
			calls.push(window);
			return reply(signal);
		},
	);
	k = await kindServer({ name: strataPlugin.name, root, server: facet }, BoardKind, context);
});
afterEach(() => k?.close());

it("lets v1 holders read and poll with their original permissions, without dispatching a one-off read", async () => {
	const principal = await k.person("Ann");
	const thing = await k.thingIn(k.pi);
	const at = { workspace: k.pi, thing };
	const expected = await k.holding(principal, k.pi, thing, async (ref, ctx) => {
		const manifest = ref.manifest!.value;
		assert.ok(manifest.latest);
		const capture = await ref.capture!({ capture: manifest.latest }, ctx);
		assert.ok(capture);
		return { manifest, capture };
	});
	for (const role of ["editor", "participant", "viewer"] as const) {
		await k.role(k.pi, thing, { kind: "person", person: principal.person }, role);
		await k.host.root(
			async (ctx) => {
				const old = await ctx.get(BoardKindV1.contract, at);
				assert.deepEqual(old.manifest!.value, expected.manifest);
				assert.deepEqual(await old.capture!({ capture: expected.capture.id }, ctx), expected.capture);
				assert.ok((await old.poll!({ base: expected.manifest.revision }, ctx)).snapshot);
				assert.equal(!!old.revise, role === "editor");
				assert.equal(!!old.freeze, role !== "viewer");
				for (const method of ["prepareOnce", "approveOnce", "revokeOnce", "shareOnce"])
					assert.equal(Reflect.get(old, method), undefined);
			},
			context,
			{ principal },
		);
	}
	assert.deepEqual(calls, []);
});

it("reserves every one-off method for people who can edit, not even an agent with edit", async () => {
	const session = ids.session("01900000-0000-7000-8000-000000000001");
	const workspace = await k.workspace(session);
	const board = await k.thingIn(workspace);
	const ann = await k.person("Ann", workspace);
	const worker = { kind: "worker", session } as const;
	for (const role of ["viewer", "participant", "editor"] as const) {
		await k.role(workspace, board, { kind: "person", person: ann.person }, role);
		await k.holding(ann, workspace, board, async (ref) => {
			for (const method of [ref.prepareOnce, ref.approveOnce, ref.revokeOnce, ref.shareOnce])
				assert.equal(!!method, role === "editor");
		});
	}
	await k.holding(worker, workspace, board, async (ref) => {
		assert.ok(ref.revise);
		for (const method of [ref.prepareOnce, ref.approveOnce, ref.revokeOnce, ref.shareOnce])
			assert.equal(method, undefined);
	});
	assert.deepEqual(calls, []);
});

it("does not dispatch a declined, expired, edited or stale plan", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const prepare = () => ref.prepareOnce!({ base: 1 }, ctx);
		const declined = await prepare();
		await ref.revokeOnce!({ id: declined.id }, ctx);
		await assert.rejects(ref.approveOnce!({ plan: declined }, ctx));
		const expired = await prepare();
		now = expired.expiresAt + 1;
		await assert.rejects(ref.approveOnce!({ plan: expired }, ctx));
		for (const field of ["window", "bytes", "operation", "home", "region"] as const) {
			const plan = await prepare();
			const change = {
				window: { ...plan.window, from: plan.window.from - plan.stepMs },
				bytes: plan.bytes + 1,
				operation: "other",
				home: "other",
				region: "other",
			};
			await assert.rejects(ref.approveOnce!({ plan: { ...plan, [field]: change[field] } }, ctx), field);
		}
		const plan = await prepare();
		const { definition } = ref.manifest!.value;
		assert.ok(
			(await ref.revise!({ base: 1, definition: { ...definition, panels: definition.panels.toReversed() } }, ctx))
				.applied,
		);
		await assert.rejects(prepare());
		await assert.rejects(ref.approveOnce!({ plan }, ctx));
		assert.deepEqual(calls, []);
	});
});

it("binds approval, cancellation and separate sharing to one person on one board", async () => {
	const ann = await k.person("Ann");
	const lee = await k.person("Lee");
	const through = await k.workspace(ids.session("01900000-0000-7000-8000-000000000001"));
	await k.role(through, through, { kind: "person", person: ann.person }, "editor");
	const board = await k.thingIn(k.pi);
	const other = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const plan = await ref.prepareOnce!({ base: 1 }, ctx);
		const { id } = plan;
		const outsiders = [
			[lee, k.pi, board],
			[ann, k.pi, other],
			[ann, through, board],
		] as const;
		for (const [who, workspace, where] of outsiders)
			await k.holding(who, workspace, where, async (peer, call) => {
				await assert.rejects(peer.approveOnce!({ plan }, call));
				await assert.rejects(peer.revokeOnce!({ id }, call));
			});
		assert.deepEqual(calls, []);
		const { snapshot, confirmation } = await ref.approveOnce!({ plan }, ctx);
		for (const [who, workspace, where] of outsiders)
			await k.holding(who, workspace, where, async (peer, call) => {
				await assert.rejects(peer.shareOnce!({ id, confirmation }, call));
				assert.equal(await peer.capture!({ capture: snapshot.id }, call), null);
			});
		await ref.revokeOnce!({ id }, ctx);
		await assert.rejects(ref.shareOnce!({ id, confirmation }, ctx));
		assert.deepEqual(calls, [plan.window]);
	});
});

it("dispatches once and keeps the private result out of poll, freeze and evidence until a separate one-time share", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const initial = ref.manifest!.value;
		const plan = await ref.prepareOnce!({ base: 1 }, ctx);
		assert.equal(plan.board, board);
		assert.equal(plan.home, k.pi);
		assert.deepEqual(plan.window, { from: now - 15 * 60_000, to: now });
		assert.equal(plan.expiresAt, now + 15 * 60_000);
		assert.deepEqual(plan, { ...plan, ...limits, service: "sample", region: "all" });
		assert.deepEqual(calls, []);
		now += 60_000; // Approval doesn't slide the window forward.
		const approve = () => ref.approveOnce!({ plan }, ctx);
		const approvals = await Promise.allSettled([approve(), approve()]);
		const approved = approvals.filter((r) => r.status === "fulfilled");
		assert.equal(approved.length, 1);
		await assert.rejects(approve());
		assert.deepEqual(calls, [plan.window]);
		const { snapshot, confirmation } = approved[0]!.value;
		assert.equal(snapshot.definition.binding, undefined);
		assert.deepEqual(snapshot.frames.coverage, plan.window);
		assert.equal(snapshot.frames.series.length, 1);
		assert.deepEqual(
			snapshot.frames.series[0]!.samples,
			counts.map((value, i) => ({ at: plan.window.from + i * plan.stepMs, value })),
		);
		assert.deepEqual([snapshot.frames.logs, snapshot.frames.spans, snapshot.frames.events], [[], [], []]);
		assert.equal(snapshot.frames.blocks, undefined);
		assert.notEqual(confirmation, plan.id);
		assert.equal(await ref.capture!({ capture: snapshot.id }, ctx), null);
		await assert.rejects(ref.freeze!({ id: snapshot.id, request: "private" }, ctx), /previewGone/);
		await assert.rejects(ref.poll!({ base: 1, original: snapshot.id }, ctx));
		const poll = await ref.poll!({ base: 1, known: snapshot.id }, ctx);
		assert.notEqual(poll.id, snapshot.id);
		assert.ok(poll.snapshot?.definition.binding);
		await assert.rejects(ref.shareOnce!({ id: plan.id, confirmation: plan.id }, ctx));
		assert.deepEqual(ref.manifest!.value, initial);
		const share = () => ref.shareOnce!({ id: plan.id, confirmation }, ctx);
		now += 10_000; // Sharing must not move the sample window or reread.
		const results = await Promise.allSettled([share(), share()]);
		const saved = results.filter((r) => r.status === "fulfilled");
		assert.equal(saved.length, 1);
		await assert.rejects(share());
		const { id } = saved[0]!.value;
		await until(ref.manifest!, (m) => m.latest === id, within("the one shared snapshot", ctx));
		assert.equal(ref.manifest!.value.captures.length, initial.captures.length + 1);
		assert.deepEqual(ref.manifest!.value.definition, initial.definition);
		assert.notEqual(id, snapshot.id);
		const viewer = await k.person("Viewer");
		await k.role(k.pi, board, { kind: "person", person: viewer.person }, "viewer");
		await k.holding(viewer, k.pi, board, async (reader, call) => {
			assert.deepEqual(await reader.capture!({ capture: id }, call), { ...snapshot, id });
			assert.equal(await reader.capture!({ capture: snapshot.id }, call), null);
		});
		await assert.rejects(ref.poll!({ base: 1, original: id }, ctx));
		assert.deepEqual(calls, [plan.window]);
	});
});

it("keeps neither pending authority nor private results across a server reload", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	const { pending, approved, confirmation, snapshot, initial } = await k.holding(
		ann,
		k.pi,
		board,
		async (ref, ctx) => {
			const initial = ref.manifest!.value;
			const approved = await ref.prepareOnce!({ base: 1 }, ctx);
			const result = await ref.approveOnce!({ plan: approved }, ctx);
			const pending = await ref.prepareOnce!({ base: 1 }, ctx);
			return { initial, pending, approved, ...result };
		},
	);
	await k.reload();
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		await assert.rejects(ref.approveOnce!({ plan: pending }, ctx));
		await assert.rejects(ref.shareOnce!({ id: approved.id, confirmation }, ctx));
		assert.deepEqual(ref.manifest!.value, initial);
		assert.equal(await ref.capture!({ capture: snapshot.id }, ctx), null);
		assert.deepEqual(calls, [approved.window]);
	});
});

it("consumes an attempt even on read failure", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const plan = await ref.prepareOnce!({ base: 1 }, ctx);
		reply = () => Promise.reject(new Error("unavailable"));
		await assert.rejects(ref.approveOnce!({ plan }, ctx));
		await assert.rejects(ref.approveOnce!({ plan }, ctx));
		assert.deepEqual(calls, [plan.window]);
	});
});

for (const cause of ["revoke", "expiry", "revision", "lost edit"] as const) {
	it(`discards a late result on ${cause} during dispatch`, async () => {
		const ann = await k.person("Ann");
		const board = await k.thingIn(k.pi);
		await k.holding(ann, k.pi, board, async (ref, ctx) => {
			const initial = ref.manifest!.value;
			const plan = await ref.prepareOnce!({ base: 1 }, ctx);
			const entered = Promise.withResolvers<AbortSignal>();
			const held = Promise.withResolvers<number[]>();
			// Even a reader that ignores cancellation cannot deliver late data.
			reply = (signal) => {
				entered.resolve(signal);
				return held.promise;
			};
			const denied = assert.rejects(ref.approveOnce!({ plan }, ctx));
			try {
				const signal = await Promise.race([entered.promise, delay(1500, null, { ref: false })]);
				assert.ok(signal, "waiting for the aggregate dispatch");
				switch (cause) {
					case "revoke":
						await ref.revokeOnce!({ id: plan.id }, ctx);
						assert.ok(signal.aborted);
						break;
					case "expiry":
						now = plan.expiresAt + 1;
						break;
					case "revision":
						assert.ok((await ref.revise!({ base: 1, definition: initial.definition }, ctx)).applied);
						break;
					case "lost edit":
						await k.role(k.pi, board, { kind: "person", person: ann.person }, "participant");
						await until(ref.state, () => !ref.approveOnce, within("loss of preview permission", ctx));
						break;
				}
			} finally {
				held.resolve([...counts]);
				await denied;
			}
			assert.deepEqual(calls, [plan.window]);
			assert.deepEqual(ref.manifest!.value.captures, initial.captures);
		});
	});
}

it("refuses to publish after expiry or a layout change without reading again", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const initial = ref.manifest!.value;
		for (const cause of ["expiry", "revision"]) {
			const plan = await ref.prepareOnce!({ base: 1 }, ctx);
			const { confirmation } = await ref.approveOnce!({ plan }, ctx);
			if (cause === "expiry") now = plan.expiresAt + 1;
			else assert.ok((await ref.revise!({ base: 1, definition: initial.definition }, ctx)).applied);
			await assert.rejects(ref.shareOnce!({ id: plan.id, confirmation }, ctx));
		}
		assert.equal(calls.length, 2);
		assert.deepEqual(ref.manifest!.value.captures, initial.captures);
	});
});

it("evicts the oldest pending plan at capacity but never a reviewed result", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const prepare = () => ref.prepareOnce!({ base: 1 }, ctx);
		const oldest = await prepare();
		const pending = [];
		for (let i = 0; i < 8; i++) pending.push(await prepare());
		await assert.rejects(ref.approveOnce!({ plan: oldest }, ctx));
		assert.deepEqual(calls, []);
		const reviewed = [];
		for (const plan of pending) {
			const { confirmation, snapshot } = await ref.approveOnce!({ plan }, ctx);
			reviewed.push({ id: plan.id, confirmation, snapshot });
		}
		await assert.rejects(prepare(), /preview limit|busy/);
		for (const { id, confirmation, snapshot } of reviewed) {
			const { id: capture } = await ref.shareOnce!({ id, confirmation }, ctx);
			assert.deepEqual(await ref.capture!({ capture }, ctx), { ...snapshot, id: capture });
		}
		assert.equal(calls.length, 8);
	});
});

it("rechecks the live home at commit, not just when a share enters the queue", async () => {
	const board = await k.thingIn(k.pi);
	const once = createOnce(Effect.succeed(now), () => Promise.resolve([...counts]));
	let home: string = k.pi;
	let queued = false;
	let written = false;
	const access = OnceAccess.of({
		actor: "ann",
		board,
		hold: k.pi,
		check: Effect.sync(() => ({ home, revision: 1 })),
		publish: (id, bindHome) =>
			fromRoam(async () => {
				bindHome(() => home);
				const { check } = once.committing(board, id);
				check(); // Still at the reviewed destination when queued.
				queued = true;
				home = "another workspace";
				check();
				written = true;
				return { id };
			}),
	});
	const publish = Effect.gen(function* () {
		const plan = yield* once.prepare(1);
		const { confirmation } = yield* once.approve(plan);
		return yield* once.share(plan.id, confirmation);
	});
	await assert.rejects(
		runRoam(Effect.provideService(publish, OnceAccess, access), context),
		/one-time preview unavailable|onceUnavailable/,
	);
	assert.ok(queued);
	assert.equal(written, false);
});
