import assert from "node:assert/strict";
import { it } from "node:test";
import { canCare, care, initial, mood, playDamage, project, stage } from "../game.ts";

const hour = 3_600_000;
const start = initial(0);

it("projects elapsed time without double counting, including after a clock rollback", () => {
	const later = project(start, 2 * hour);
	assert.deepEqual(later, { ...start, updatedAt: 2 * hour, food: 62, joy: 74, hygiene: 71, energy: 77 });
	assert.equal(mood(start), "happy");
	assert.equal(mood(later), "content");
	assert.deepEqual(project(project(start, hour / 4), 2 * hour), later);
	assert.deepEqual(project(later, hour), later);
	assert.equal(care(start, "feed", hour).energy, 81);
});

it("charges for play, caps boosts and does not grow on unavailable actions", () => {
	const played = care(start, "play", 0);
	assert.deepEqual(played, { ...start, food: 62, energy: 70, hygiene: 65, joy: 100, growth: 5 });
	const clean = care(played, "wash", 0);
	assert.equal(clean.hygiene, 100);
	assert.equal(care(clean, "wash", 0), clean);
	const fed = care(start, "feed", 0);
	assert.equal(fed.food, 100);
	assert.equal(care(fed, "feed", 0), fed);
});

it("charges health for each missing resource and never underflows", () => {
	assert.equal(playDamage({ ...start, energy: 15, food: 8 }), 0);
	assert.equal(playDamage({ ...start, energy: 14 }), 20);
	assert.equal(playDamage({ ...start, food: 7 }), 20);
	const depleted = { ...start, energy: 14, food: 7 };
	assert.ok(canCare(depleted, "play"));
	assert.equal(playDamage(depleted), 40);
	const played = care(depleted, "play", 0);
	assert.equal(played.energy, 0);
	assert.equal(played.food, 0);
	assert.equal(played.health, 60);
});

it("loses health only after depletion, without double charging", () => {
	assert.equal(project(start, 17.5 * hour).health, 100);
	assert.equal(project(start, 22 * hour).health, 82);
	assert.equal(project({ ...start, energy: 4 }, 2 * hour).health, 96);
});

it("heals only during fed sleep, even when a visit crosses the food boundary", () => {
	const asleep = { ...start, health: 85, food: 6, sleeping: true };
	assert.equal(project(asleep, hour).health, 95);
	assert.equal(project(asleep, 4 * hour).health, 96);
	for (const state of [asleep, start, { ...asleep, health: 10, food: 3 }]) {
		for (const end of [4 * hour, 42.5 * hour, 100 * hour]) {
			assert.deepEqual(project(project(state, 1234567), end), project(state, end));
		}
	}
});

it("death from neglect or excessive play is permanent", () => {
	const dead = project(start, 1000 * hour);
	assert.equal(dead.health, 0);
	assert.equal(dead.updatedAt, 42.5 * hour);
	const lost = care({ ...start, health: 10, energy: 1 }, "play", 0);
	assert.equal(lost.health, 0);
	for (const pet of [dead, lost, { ...lost, sleeping: true }]) {
		assert.equal(project(pet, 2000 * hour), pet);
		for (const action of ["play", "feed", "wash", "sleep", "wake"] as const) {
			assert.equal(canCare(pet, action), false);
			assert.equal(care(pet, action, 2000 * hour), pet);
		}
	}
});

it("can recover before death with food and sleep", () => {
	const away = project(start, 39 * hour);
	assert.equal(mood(away), "hungry");
	const fed = care(away, "feed", away.updatedAt);
	assert.equal(mood(fed), "tired");
	const asleep = care(fed, "sleep", fed.updatedAt);
	assert.equal(mood(asleep), "sleeping");
	assert.equal(care(asleep, "wake", fed.updatedAt).energy, 0);
	assert.equal(care(asleep, "play", fed.updatedAt + hour), asleep);
	const rested = care(asleep, "wake", fed.updatedAt + 5 * hour);
	assert.equal(rested.energy, 100);
	assert.equal(mood(rested), "dirty");
	const clean = care(rested, "wash", rested.updatedAt);
	assert.equal(mood(clean), "sad");
	assert.ok(canCare(clean, "play"));
});

it("grows through care and never loses a stage", () => {
	let pet = start;
	assert.equal(stage(pet), "seedling");
	for (let n = 1; n <= 21; n++) {
		pet = care(pet, "feed", n * hour);
		if (n === 5) assert.equal(stage(pet), "sprout");
		if (n === 15) assert.equal(stage(pet), "bloom");
	}
	assert.equal(pet.growth, 100);
	assert.equal(stage(project(pet, 999 * hour)), "bloom");
});
