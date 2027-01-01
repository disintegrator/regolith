import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, ThingPlace, until, Workspace } from "@earendil-works/pi-roam/v1";
import { ids, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { BoardKind } from "../contract.ts";
import type { Interval } from "../model.ts";
import { strataPlugin } from "../plugin.ts";
import { server } from "../server-factory.ts";
import { limits } from "../source/limits.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

it("refuses a queued share after a real move, even when the same editor still holds the board", async () => {
	const calls: Interval[] = [];
	const queued = Promise.withResolvers<() => string | undefined>();
	const proceed = Promise.withResolvers<void>();
	const facet = server(
		Effect.succeed(Date.UTC(2026, 11, 9)),
		async (window) => {
			calls.push(window);
			return Array.from({ length: limits.buckets }, (_, i) => i);
		},
		async (home) => {
			queued.resolve(home);
			const released = await Promise.race([proceed.promise, delay(2500, "move timed out", { ref: false })]);
			assert.equal(released, undefined, "waiting for the move before appending");
		},
	);
	const k = await kindServer({ name: strataPlugin.name, root, server: facet }, BoardKind, context);
	try {
		const thing = await k.thingIn(k.pi);
		const workspace = await k.workspace(ids.session("01900000-0000-7000-8000-000000000001"));
		const admin = await k.person("Admin");
		for (const where of [k.pi, workspace])
			await k.role(where, where, { kind: "person", person: admin.person }, "admin");
		// Hold through the destination both before and after moving. The editor loses no ticks.
		const ann = await k.person("Ann");
		await k.role(workspace, workspace, { kind: "person", person: ann.person }, "editor");
		const initial = await k.holding(ann, workspace, thing, async (ref, ctx) => {
			const before = ref.manifest!.value;
			assert.ok(before.latest);
			const previous = await ref.capture!({ capture: before.latest }, ctx);
			assert.ok(previous);
			const plan = await ref.prepareOnce!({ base: before.revision }, ctx);
			assert.equal(plan.home, k.pi);
			const { confirmation, snapshot } = await ref.approveOnce!({ plan }, ctx);
			assert.deepEqual(calls, [plan.window]);
			const input = { id: plan.id, confirmation };
			const result = Promise.allSettled([ref.shareOnce!(input, ctx)]);
			try {
				const home = await Promise.race([queued.promise, delay(1500, null, { ref: false })]);
				assert.ok(home, "waiting for the authorized share to queue");
				assert.equal(home(), k.pi);
				await k.host.root(async (rootCtx) => {
					const place = await rootCtx.get(ThingPlace, { thing });
					await k.host.root(
						async (call) => {
							const destination = await call.get(Workspace, { workspace });
							await destination.moveThing!({ thing, from: k.pi }, call);
						},
						context,
						{ principal: admin },
					);
					await until(
						place.workspace,
						(current) => current === workspace,
						within("the board's new home", rootCtx),
					);
					assert.equal(home(), workspace);
				}, context);
			} finally {
				proceed.resolve();
			}
			const [share] = await result;
			assert.equal(share.status, "rejected");
			assert.match(String(share.reason), /one-time preview unavailable|onceUnavailable/);
			await assert.rejects(ref.shareOnce!(input, ctx));
			const next = await ref.prepareOnce!({ base: plan.base }, ctx);
			assert.equal(next.home, workspace);
			await ref.revokeOnce!({ id: next.id }, ctx);
			return { before, previous, privateId: snapshot.id };
		});
		await k.reload();
		await k.holding(ann, workspace, thing, async (ref, ctx) => {
			assert.deepEqual(ref.manifest!.value, initial.before);
			assert.deepEqual(await ref.capture!({ capture: initial.previous.id }, ctx), initial.previous);
			assert.equal(await ref.capture!({ capture: initial.privateId }, ctx), null);
		});
		assert.equal(calls.length, 1);
	} finally {
		proceed.resolve();
		await k.close();
	}
});
