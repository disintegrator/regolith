import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, epochOf, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ids, kindServer, type KindServer, within } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { BoardKind, BoardKindV2 } from "../contract.ts";
import type { Interval } from "../model.ts";
import { strataPlugin } from "../plugin.ts";
import { server } from "../server-factory.ts";
import type { Grant, PilotProvider, Subject } from "../source/grant.ts";
import { limits } from "../source/limits.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const start = Date.UTC(2026, 11, 9);
const counts = Array.from({ length: limits.buckets }, (_, index) => index + 113);
// This double never opens files, sockets or credentials. The grant names a fixed historical window.
function fixture() {
	const grant: Grant = {
		id: "not-a-public-plan",
		origin: "https://counts.invalid",
		revision: "operator-v1",
		expiresAt: start + 300_000,
		window: { from: epochOf(start - 1_800_000), to: epochOf(start - 900_000) },
	};
	const state = {
		grant,
		enabled: true,
		stop: new AbortController(),
		offers: [] as Subject[],
		claims: [] as { subject: Subject; grant: Grant }[],
		reads: [] as Interval[],
		localReads: [] as Interval[],
		closed: 0,
		released: Promise.withResolvers<void>(),
		onOffer: () => Promise.resolve(),
		before: () => Promise.resolve(),
		after: () => Promise.resolve(),
		reply: (_signal: AbortSignal) => Promise.resolve([...counts]),
	};
	const live = () => state.enabled && !state.stop.signal.aborted;
	const provider: PilotProvider = {
		async offer(subject) {
			state.offers.push(subject);
			await state.onOffer();
			return live() && !state.claims.length ? structuredClone(grant) : null;
		},
		async current() {
			return live();
		},
		async claim(subject, offered) {
			state.claims.push({ subject, grant: offered });
			if (!live() || state.claims.length !== 1) throw new Error("not available");
			return {
				signal: state.stop.signal,
				async check() {
					if (state.reads.length) await state.after();
					return live();
				},
				close() {
					state.closed++;
					state.released.resolve();
				},
				async read(window, signal, beforeDispatch) {
					await state.before();
					await beforeDispatch();
					state.reads.push(window);
					return state.reply(signal);
				},
			};
		},
	};
	return { provider, state };
}
let k: KindServer<typeof BoardKind>;
let now: number;
let source: ReturnType<typeof fixture>["state"];
beforeEach(async () => {
	now = start;
	const { provider, state } = fixture();
	source = state;
	const facet = server(
		Effect.sync(() => now),
		async (window) => {
			state.localReads.push(window);
			return [...counts];
		},
		undefined,
		provider,
	);
	k = await kindServer({ name: strataPlugin.name, root, server: facet }, BoardKind, context);
});
afterEach(async () => {
	await k?.close();
	assert.deepEqual(source.localReads, [], "pilot must not call the synthetic reader");
});

it("defaults to disabled when no provider is supplied", async () => {
	// Reload with the factory default rather than the process's operator configuration.
	await k.world.reload(strataPlugin.name, context, server(Effect.succeed(start)));
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		assert.equal(await ref.pilotAvailable!({}, ctx), false);
		await assert.rejects(ref.preparePilot!({ base: 1 }, ctx));
		assert.equal(await ref.pilotCurrent!({ id: "unknown" }, ctx), false);
		const local = await ref.prepareOnce!({ base: 1 }, ctx);
		await ref.revokeOnce!({ id: local.id }, ctx);
	});
	assert.deepEqual(source.offers, []);
});

it("never accepts a private ticket as a synthetic preview or vice versa", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const local = await ref.prepareOnce!({ base: 1 }, ctx);
		const pilot = await ref.preparePilot!({ base: 1 }, ctx);
		await assert.rejects(ref.approveOnce!({ plan: { ...local, id: pilot.id } }, ctx));
		await assert.rejects(ref.approvePilot!({ plan: { ...pilot, id: local.id } }, ctx));
		await assert.rejects(ref.revokeOnce!({ id: pilot.id }, ctx));
		await assert.rejects(ref.revokePilot!({ id: local.id }, ctx));
		assert.equal(await ref.pilotCurrent!({ id: pilot.id }, ctx), true);
		await ref.revokeOnce!({ id: local.id }, ctx);
		await ref.revokePilot!({ id: pilot.id }, ctx);
	});
	assert.deepEqual(source.claims, []);
});

it("keeps pilot calls off v2 holders, agents and people below editor", async () => {
	const session = ids.session("01900000-0000-7000-8000-000000000001");
	const workspace = await k.workspace(session);
	const thing = await k.thingIn(workspace);
	const principal = await k.person("Ann", workspace);
	const methods = ["pilotAvailable", "pilotCurrent", "preparePilot", "approvePilot", "revokePilot"] as const;
	await k.host.root(
		async (ctx) => {
			const old = await ctx.get(BoardKindV2.contract, { workspace, thing });
			assert.ok(old.prepareOnce);
			const plan = await old.prepareOnce({ base: 1 }, ctx);
			await old.revokeOnce!({ id: plan.id }, ctx);
			for (const method of methods) assert.equal(Reflect.get(old, method), undefined);
		},
		context,
		{ principal },
	);
	await k.holding({ kind: "worker", session }, workspace, thing, async (ref) => {
		assert.ok(ref.revise);
		for (const method of methods) assert.equal(ref[method], undefined);
	});
	for (const role of ["participant", "viewer"] as const) {
		await k.role(workspace, thing, { kind: "person", person: principal.person }, role);
		await k.holding(principal, workspace, thing, async (ref) => {
			for (const method of methods) assert.equal(ref[method], undefined);
		});
	}
	assert.deepEqual(source.offers, []);
	assert.deepEqual(source.claims, []);
});

it("fails closed with no matching operator grant", async () => {
	source.enabled = false;
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		assert.equal(await ref.pilotAvailable!({}, ctx), false);
		await assert.rejects(ref.preparePilot!({ base: 1 }, ctx));
		assert.deepEqual(source.claims, []);
		assert.deepEqual(source.reads, []);
	});
});

it("rejects a plan if its board changes while the provider looks up an offer", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const { definition } = ref.manifest!.value;
		let changed = false;
		source.onOffer = async () => {
			changed = (await ref.revise!({ base: 1, definition }, ctx)).applied;
		};
		await assert.rejects(ref.preparePilot!({ base: 1 }, ctx));
		assert.ok(changed);
		assert.deepEqual(source.claims, []);
	});
});

it("claims the exact reviewed grant once and returns only a private, unbound projection", async () => {
	const ann = await k.person("Ann");
	const board = await k.thingIn(k.pi);
	const hold = await k.workspace(ids.session("01900000-0000-7000-8000-000000000001"));
	await k.role(hold, hold, { kind: "person", person: ann.person }, "editor");
	const subject = { person: ann.person, board, home: k.pi, hold, base: 1 };
	const { initial, snapshot } = await k.holding(ann, hold, board, async (ref, ctx) => {
		const initial = ref.manifest!.value;
		assert.deepEqual(source.offers, []);
		assert.equal(await ref.pilotAvailable!({}, ctx), true);
		const plan = await ref.preparePilot!({ base: 1 }, ctx);
		assert.deepEqual(plan, {
			...limits,
			source: "https.v1",
			id: plan.id,
			board,
			home: k.pi,
			base: 1,
			window: source.grant.window,
			origin: source.grant.origin,
			revision: source.grant.revision,
			expiresAt: source.grant.expiresAt,
			service: "sample",
			region: "all",
		});
		assert.notEqual(plan.id, source.grant.id);
		const { id } = plan;
		assert.equal(await ref.pilotCurrent!({ id }, ctx), true);
		assert.deepEqual(source.claims, []);
		assert.deepEqual(source.reads, []);
		const approve = () => ref.approvePilot!({ plan }, ctx);
		const attempts = await Promise.allSettled([approve(), approve()]);
		const delivered = attempts.filter((x) => x.status === "fulfilled");
		assert.equal(delivered.length, 1);
		await assert.rejects(approve());
		assert.ok(source.offers.length > 0);
		for (const offer of source.offers) assert.deepEqual(offer, subject);
		assert.deepEqual(source.claims, [{ subject, grant: source.grant }]);
		assert.equal(source.closed, 1);
		const result = delivered[0]!.value;
		assert.deepEqual(Object.keys(result), ["snapshot"]);
		const { snapshot } = result;
		assert.equal(snapshot.definition.binding, undefined);
		assert.deepEqual(snapshot.frames.coverage, source.grant.window);
		assert.deepEqual(
			snapshot.frames.series[0]!.samples,
			counts.map((value, i) => ({ value, at: plan.window.from + i * limits.stepMs })),
		);
		assert.doesNotMatch(JSON.stringify(snapshot), /counts\.invalid|operator-v1|not-a-public-plan/);
		assert.equal(await ref.pilotCurrent!({ id }, ctx), true);
		await assert.rejects(ref.shareOnce!({ id, confirmation: id }, ctx));
		await assert.rejects(ref.freeze!({ id: snapshot.id, request: "private" }, ctx));
		await assert.rejects(ref.poll!({ base: 1, original: snapshot.id }, ctx));
		assert.equal(await ref.capture!({ capture: snapshot.id }, ctx), null);
		source.enabled = false;
		assert.equal(await ref.pilotCurrent!({ id }, ctx), false);
		return { initial, snapshot };
	});
	await k.reload();
	await k.holding(ann, hold, board, async (ref, ctx) => {
		assert.deepEqual(ref.manifest!.value, initial);
		assert.equal(await ref.capture!({ capture: snapshot.id }, ctx), null);
	});
	assert.deepEqual(source.reads, [source.grant.window]);
});

it("rejects another actor, a different board, plan edits, denial and expiry before dispatch", async () => {
	const ann = await k.person("Ann");
	const lee = await k.person("Lee");
	const board = await k.thingIn(k.pi);
	const other = await k.thingIn(k.pi);
	await k.holding(ann, k.pi, board, async (ref, ctx) => {
		const prepare = () => ref.preparePilot!({ base: 1 }, ctx);
		const plan = await prepare();
		for (const [actor, where] of [
			[lee, board],
			[ann, other],
		] as const)
			await k.holding(actor, k.pi, where, async (peer, call) => {
				await assert.rejects(peer.approvePilot!({ plan }, call));
				await assert.rejects(peer.revokePilot!({ id: plan.id }, call));
			});
		await ref.revokePilot!({ id: plan.id }, ctx);
		await assert.rejects(ref.approvePilot!({ plan }, ctx));
		for (const edit of [
			{ origin: "https://other.invalid" },
			{ revision: "changed" },
			{ window: { ...plan.window, to: epochOf(plan.window.to + 60_000) } },
		]) {
			const reviewed = await prepare();
			await assert.rejects(ref.approvePilot!({ plan: { ...reviewed, ...edit } }, ctx));
		}
		const expired = await prepare();
		now = expired.expiresAt + 1;
		await assert.rejects(ref.approvePilot!({ plan: expired }, ctx));
		assert.deepEqual(source.claims, []);
		assert.deepEqual(source.reads, []);
	});
});

for (const phase of ["before dispatch", "before delivery"] as const) {
	for (const change of ["revision", "lost edit", "expiry", "revoked grant", "revoked preview"] as const) {
		it(`rejects ${change} ${phase} and closes the lease`, async () => {
			const ann = await k.person("Ann");
			const board = await k.thingIn(k.pi);
			await k.holding(ann, k.pi, board, async (ref, ctx) => {
				const initial = ref.manifest!.value;
				const plan = await ref.preparePilot!({ base: 1 }, ctx);
				const started = Promise.withResolvers<void>();
				const released = Promise.withResolvers<void>();
				const pause = async () => {
					started.resolve();
					const timedOut = await Promise.race([released.promise, delay(1500, true, { ref: false })]);
					assert.equal(timedOut, undefined, `waiting for ${change}`);
				};
				if (phase === "before dispatch") source.before = pause;
				else source.after = pause; // Last lease check after the reply, before returning it.
				const result = Promise.allSettled([ref.approvePilot!({ plan }, ctx)]);
				try {
					const timedOut = await Promise.race([started.promise, delay(1200, true, { ref: false })]);
					assert.equal(timedOut, undefined, `waiting for ${phase}`);
					switch (change) {
						case "revision":
							assert.ok((await ref.revise!({ base: 1, definition: initial.definition }, ctx)).applied);
							break;
						case "lost edit":
							await k.role(k.pi, board, { kind: "person", person: ann.person }, "participant");
							await until(ref.state, () => !ref.approvePilot, within("loss of pilot permission", ctx));
							break;
						case "expiry":
							now = plan.expiresAt + 1;
							break;
						case "revoked grant":
							source.stop.abort();
							break;
						case "revoked preview":
							await ref.revokePilot!({ id: plan.id }, ctx);
							break;
					}
				} finally {
					released.resolve();
				}
				const [attempt] = await result;
				assert.equal(attempt.status, "rejected");
				assert.equal(source.closed, 1);
				assert.equal(source.claims.length, 1);
				assert.deepEqual(source.reads, phase === "before dispatch" ? [] : [source.grant.window]);
				assert.deepEqual(ref.manifest!.value.captures, initial.captures);
			});
		});
	}
}

for (const outcome of ["provider failure", "malformed counts"] as const) {
	it(`redacts ${outcome}, closes the lease and does not retry`, async () => {
		const ann = await k.person("Ann");
		const board = await k.thingIn(k.pi);
		await k.holding(ann, k.pi, board, async (ref, ctx) => {
			source.reply = async () => {
				if (outcome === "provider failure") throw new Error("private provider detail");
				return [-1, ...counts.slice(1)];
			};
			const plan = await ref.preparePilot!({ base: 1 }, ctx);
			await assert.rejects(ref.approvePilot!({ plan }, ctx), (error) => {
				assert.match(String(error), /private pilot unavailable|pilotUnavailable/);
				assert.doesNotMatch(String(error), /private provider detail|counts\.invalid/);
				return true;
			});
			await assert.rejects(ref.approvePilot!({ plan }, ctx));
			assert.equal(await ref.pilotCurrent!({ id: plan.id }, ctx), false);
			assert.deepEqual(source.reads, [plan.window]);
			assert.equal(source.claims.length, 1);
			assert.equal(source.closed, 1);
		});
	});
}

for (const cause of ["operator kill", "caller cancellation", "preview cancellation"] as const) {
	it(`propagates ${cause} to an in-flight read and suppresses a late result`, async () => {
		const ann = await k.person("Ann");
		const board = await k.thingIn(k.pi);
		await k.holding(ann, k.pi, board, async (ref, ctx) => {
			const initial = ref.manifest!.value;
			const plan = await ref.preparePilot!({ base: 1 }, ctx);
			const entered = Promise.withResolvers<AbortSignal>();
			const late = Promise.withResolvers<number[]>();
			source.reply = (signal) => {
				entered.resolve(signal);
				return late.promise;
			};
			const caller = new AbortController();
			const outcome = Promise.allSettled([ref.approvePilot!({ plan }, withAbortSignal(caller.signal, ctx))]);
			try {
				const signal = await Promise.race([entered.promise, delay(1200, null, { ref: false })]);
				assert.ok(signal, "waiting for dispatch");
				assert.equal(signal.aborted, false);
				if (cause === "operator kill") source.stop.abort();
				else if (cause === "caller cancellation") caller.abort();
				else await ref.revokePilot!({ id: plan.id }, ctx);
				if (!signal.aborted)
					await Promise.race([
						new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
						delay(1200, null, { ref: false }),
					]);
				assert.ok(signal.aborted, "cancellation must reach the provider before the late reply");
			} finally {
				late.resolve([...counts]);
			}
			const [reply] = await outcome;
			assert.equal(reply.status, "rejected");
			await Promise.race([source.released.promise, delay(1200, null, { ref: false })]);
			assert.equal(source.closed, 1, "waiting for lease release");
			assert.deepEqual(source.reads, [plan.window]);
			assert.equal(await ref.pilotCurrent!({ id: plan.id }, ctx), false);
			await assert.rejects(ref.approvePilot!({ plan }, ctx));
			assert.deepEqual(ref.manifest!.value, initial);
		});
	});
}
