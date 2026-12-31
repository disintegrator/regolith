import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { Pull, Snapshot } from "./contract.ts";
import { checkout, inspect } from "./discovery.ts";

// Active and current belong to this checkout, not to the history shared between conversations.
function sameHistory(pulls: readonly Pull[], history: readonly Pull[]) {
	if (pulls.length !== history.length) return false;
	const known = new Map(pulls.map((p) => [p.url, p]));
	return history.every((p) => {
		const last = known.get(p.url);
		return last !== undefined && last.state === p.state && last.title === p.title && last.branch === p.branch;
	});
}

/** One cache per Probe. Never cache Git: even a commit on the same branch should show its new revision. */
export function readCheckout() {
	let cache: { at: number; until: number; snapshot: Snapshot } | undefined;
	return Effect.fnUntraced(function* (history: readonly Pull[], force = false) {
		const at = yield* checkout;
		const now = yield* Clock.currentTimeMillis;
		if (!force && cache !== undefined && now < cache.until) {
			const last = cache.snapshot;
			if (
				last.root === at.root &&
				last.branch === at.branch &&
				last.repository === at.repository &&
				sameHistory(last.pulls, history)
			)
				return { ...last, ...at, ageMs: Math.max(0, now - cache.at) };
		}
		const snapshot = yield* inspect(history, at);
		const checked = yield* Clock.currentTimeMillis;
		cache = { at: checked, until: checked + (snapshot.unavailable ? 15_000 : 60_000), snapshot };
		return snapshot;
	});
}
