// Current/active belong to a particular checkout, never to session history.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { RoamError } from "../../shared/roam.ts";
import type { Pull, Snapshot } from "./contract.ts";

export class History extends Context.Service<
	History,
	{
		load: Effect.Effect<Pull[], RoamError>;
		inspect: (history: Pull[], force: boolean) => Effect.Effect<Snapshot, RoamError>;
		save: (pulls: Pull[]) => Effect.Effect<void, RoamError>;
	}
>()("regolith.bearing/History") {}

export const read = Effect.fnUntraced(function* (force: boolean) {
	const source = yield* History;
	const before = yield* source.load;
	const snapshot = yield* source.inspect(before, force);
	// Do not write on every poll, or replay stale metadata for unchanged PRs from a concurrent read.
	const old = new Map(before.map((p) => [p.url.toLowerCase(), p]));
	const changed = snapshot.pulls.filter((p) => {
		const prior = old.get(p.url.toLowerCase());
		return prior === undefined || prior.state !== p.state || prior.title !== p.title || prior.branch !== p.branch;
	});
	if (changed.length > 0) yield* source.save(changed);
	return snapshot;
});

/** Merge against the latest committed history, not the copy we sent to the worker. */
export function merge(previous: Pull[], changes: Pull[]): Pull[] {
	const byUrl = new Map(previous.map((p) => [p.url.toLowerCase(), p]));
	for (const p of changes) byUrl.set(p.url.toLowerCase(), { ...p, current: false, active: false });
	return [...byUrl.values()];
}
