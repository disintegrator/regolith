import { epochOf, type Static } from "@earendil-works/pi-roam/v1";
import type { snapshot, action } from "./contract.ts";

export type State = Static<typeof snapshot>;
export type Action = Static<typeof action>;

export function initial(nowMs: number): State {
	return {
		health: 100,
		grace: false,
		food: 70,
		joy: 80,
		hygiene: 75,
		energy: 85,
		growth: 0,
		sleeping: false,
		updatedAt: epochOf(nowMs),
	};
}

function clamp(value: number) {
	return Math.max(0, Math.min(100, value));
}

// Use half-millisecond ticks for half-speed sleep. Integer arithmetic keeps a
// split visit from crossing a damage or death threshold due to rounding.
const ticksPerMs = 2;
const hour = 3_600_000 * ticksPerMs;
function units(points: number) {
	return Math.round(points * hour);
}
function points(value: number) {
	return clamp(Math.round(value) / hour);
}

/** Sleep heals until food runs out. Awake, the first empty resource starts
 * damage. Only one damage rate applies, and time stops at death. */
export function project(state: State, nowMs: number): State {
	if (nowMs <= state.updatedAt || state.health === 0) return state;
	const elapsed = (nowMs - state.updatedAt) * ticksPerMs;
	const food = units(state.food);
	const energy = units(state.energy);
	const safe = state.sleeping ? food / 2 : Math.min(food, energy) / 4;
	const rested = state.sleeping ? Math.min(elapsed, safe) : 0;
	const peak = Math.min(units(100), units(state.health) + 10 * rested);
	const lifetime = state.grace ? Infinity : safe + peak / 4;
	const duration = Math.min(elapsed, lifetime);
	const active = state.sleeping ? duration / 2 : duration;
	return {
		...state,
		health: state.grace ? 100 : points(peak - 4 * Math.max(0, duration - safe)),
		food: points(food - 4 * active),
		joy: points(units(state.joy) - 3 * active),
		hygiene: points(units(state.hygiene) - 2 * active),
		energy: points(energy + (state.sleeping ? 25 : -4) * duration),
		updatedAt: epochOf(state.updatedAt + Math.ceil(duration / ticksPerMs)),
	};
}

export function playDamage(state: State): number {
	return (state.energy < 15 ? 20 : 0) + (state.food < 8 ? 20 : 0);
}

export function stage({ growth }: State) {
	return growth >= 75 ? "bloom" : growth >= 25 ? "sprout" : "seedling";
}

export function mood({ food, joy, energy, hygiene, sleeping }: State) {
	if (sleeping) return "sleeping";
	const lowest = Math.min(food, joy, energy, hygiene);
	if (lowest >= 65) return "happy";
	if (lowest >= 35) return "content";
	if (lowest === food) return "hungry";
	if (lowest === energy) return "tired";
	if (lowest === hygiene) return "dirty";
	return "sad";
}

export function canCare(state: State, choice: Action): boolean {
	if (state.health === 0) return false;
	if (state.sleeping) return choice === "wake";
	switch (choice) {
		case "wake":
			return false;
		case "sleep":
			return true;
		case "feed":
			return state.food < 99;
		case "wash":
			return state.hygiene < 99;
		case "play":
			return true;
	}
}

/** Recheck availability against the latest snapshot, including another visitor's care. */
export function care(saved: State, choice: Action, nowMs: number): State {
	const state = { ...project(saved, nowMs), grace: false };
	if (!canCare(state, choice)) return saved;
	const growth = clamp(state.growth + 5);
	switch (choice) {
		case "feed":
			return { ...state, food: clamp(state.food + 35), growth };
		case "wash":
			return { ...state, hygiene: clamp(state.hygiene + 45), growth };
		case "play":
			return {
				...state,
				joy: clamp(state.joy + 30),
				health: clamp(state.health - playDamage(state)),
				energy: clamp(state.energy - 15),
				food: clamp(state.food - 8),
				hygiene: clamp(state.hygiene - 10),
				growth,
			};
		case "sleep":
			return { ...state, sleeping: true };
		case "wake":
			return { ...state, sleeping: false };
	}
}
