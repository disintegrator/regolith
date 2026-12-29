// Two posts at once: the channel's row ends at the newer one, whichever publication is slower. In memory, where the test
// says which that is.
import assert from "node:assert/strict";
import { it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { ChannelRows, inTurn } from "../channel-row.ts";
import type { ChannelId, ChannelSummary } from "../contract.ts";

const CHANNEL = "c1" as ChannelId;

it("a slower publication never takes the row back", async () => {
	let stored = 1;
	let said: ChannelSummary | null = null;
	const publish = inTurn();
	await Effect.runPromise(
		Effect.gen(function* () {
			const slow = yield* Deferred.make<void>();
			const rows = ChannelRows.of({
				spoken: Effect.succeed([CHANNEL]),
				newest: () => Effect.sync(() => ({ n: stored, at: ids.epochMs(stored) })),
				said: () => Effect.sync(() => said),
				say: (_channel, summary) =>
					Effect.gen(function* () {
						// The first message's row is on its way while the second is posted and published.
						if (summary.newest === 1) yield* Deferred.await(slow);
						said = summary;
					}),
			});
			const publishing = publish(CHANNEL).pipe(Effect.provideService(ChannelRows, rows));
			const first = yield* Effect.forkChild(publishing, { startImmediately: true });
			stored = 2;
			const second = yield* Effect.forkChild(publishing, { startImmediately: true });
			yield* Deferred.succeed(slow, undefined);
			yield* Fiber.join(first);
			yield* Fiber.join(second);
		}),
	);
	assert.deepEqual(said, { newest: 2, needsYou: 0 });
});
