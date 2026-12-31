import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, defineFacet, epochOf, until } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { pet, petV1, snapshotV1 } from "../contract.ts";
import { project } from "../game.ts";
import { petPlugin } from "../plugin.ts";
import petServer from "../server.ts";

const old = { food: 70, joy: 80, hygiene: 75, energy: 85, growth: 55, sleeping: false, updatedAt: epochOf(1) };
const garden = petPlugin.thingValue(petV1, "garden", {
	version: 1,
	schema: snapshotV1,
	empty: { ...old, growth: 0, updatedAt: epochOf(0) },
});
const oldServer = defineFacet((host) => {
	thingServer(host, petV1, {
		values: [garden],
		making: async ({ thing }, ctx) => {
			await garden.start(thing, old, ctx);
		},
		implement: ({ thing, self }) => {
			const saved = garden.at(self, thing);
			return { snapshot: () => saved.value, care: async () => null };
		},
	});
});

it("reopens a v1 garden without retroactive damage and starts health on first care", async (t) => {
	const k = await kindServer(
		{ name: petPlugin.name, root: fileURLToPath(new URL("../", import.meta.url)), server: oldServer },
		pet,
		context,
	);
	t.after(() => k.close());
	const principal = await k.person("Ann");
	const thing = await k.thingIn(k.pi);
	await k.role(k.pi, thing, { kind: "person", person: principal.person }, "participant");
	await k.world.reload(petPlugin.name, context, petServer);
	await k.holding(principal, k.pi, thing, async (ref, ctx) => {
		await until(ref.snapshot!, (s) => s.grace && s.health === 100 && s.growth === 55, within("migrated garden", ctx));
		const elapsed = project(ref.snapshot!.value, 360000000);
		assert.equal(elapsed.food, 0);
		assert.equal(elapsed.health, 100);
	});
	await k.host.root(
		async (ctx) => {
			const legacy = await ctx.get(petV1.contract, { thing, workspace: k.pi });
			await until(legacy.snapshot!, (s) => s.growth === 55, within("v1 visitor", ctx));
			assert.deepEqual(legacy.snapshot!.value, old);
			await legacy.care!({ action: "feed" }, ctx);
		},
		context,
		{ principal },
	);
	await k.world.reload(petPlugin.name, context, petServer);
	await k.holding(principal, k.pi, thing, async (ref, ctx) => {
		await until(
			ref.snapshot!,
			(s) => !s.grace && s.health === 100 && s.food === 35 && s.growth === 60,
			within("saved v2 care", ctx),
		);
		const saved = ref.snapshot!.value;
		assert.equal(project(saved, saved.updatedAt + 3600000).health, 96);
	});
});
