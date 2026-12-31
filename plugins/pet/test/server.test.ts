import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { pet } from "../contract.ts";
import { petPlugin } from "../plugin.ts";
import petServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof pet>;
beforeEach(async () => {
	k = await kindServer({ name: petPlugin.name, root: ROOT, server: petServer }, pet, context);
});
afterEach(() => k.close());

it("keeps care across visits, isolates gardens, and limits viewers to visits", async () => {
	const ann = await k.person("Ann");
	const first = await k.thingIn(k.pi);
	const second = await k.thingIn(k.pi);
	const person = { kind: "person", person: ann.person } as const;
	await k.role(k.pi, first, person, "participant");
	await k.holding(ann, k.pi, first, async (ref, ctx) => {
		await until(ref.snapshot!, (s) => s.updatedAt > 0 && s.food === 70, within("new seedling", ctx));
		await Promise.all([ref.care!({ action: "play" }, ctx), ref.care!({ action: "play" }, ctx)]);
		await until(ref.snapshot!, (s) => s.growth === 10, within("both games", ctx));
		await ref.care!({ action: "sleep" }, ctx);
		await assert.rejects(ref.care!({ action: "play" }, ctx), /pet: care unavailable/);
	});
	await k.role(k.pi, first, person, "viewer");
	await k.holding(ann, k.pi, first, async (ref, ctx) => {
		assert.equal(ref.care, undefined);
		await until(ref.snapshot!, (s) => s.sleeping && s.growth === 10 && s.food <= 54, within("sleeping pet", ctx));
	});
	await k.role(k.pi, second, person, "viewer");
	await k.holding(ann, k.pi, second, async (ref, ctx) => {
		await until(ref.snapshot!, (s) => !s.sleeping && s.growth === 0, within("separate seedling", ctx));
	});
});

it("requires explicit confirmation if the latest state makes play fatal", async () => {
	const ann = await k.person("Ann");
	const thing = await k.thingIn(k.pi);
	await k.role(k.pi, thing, { kind: "person", person: ann.person }, "participant");
	await k.holding(ann, k.pi, thing, async (ref, ctx) => {
		for (let n = 0; n < 8; n++) await ref.care!({ action: "play" }, ctx);
		await assert.rejects(ref.care!({ action: "play" }, ctx), /pet: confirm death/);
		await until(
			ref.snapshot!,
			(s) => s.health > 0 && s.health <= 40 && s.growth === 40,
			within("surviving pet", ctx),
		);
		await ref.care!({ action: "play", confirmDeath: true }, ctx);
		await until(ref.snapshot!, (s) => s.health === 0 && s.growth === 45, within("confirmed death", ctx));
		await assert.rejects(ref.care!({ action: "feed" }, ctx), /pet: care unavailable/);
	});
});
