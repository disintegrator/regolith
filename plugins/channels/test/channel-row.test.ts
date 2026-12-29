// Publishing the channels' rows. In memory, where the test says which publication is slower and which one fails.
import assert from "node:assert/strict";
import { it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { ChannelRows, inTurn, publishAll } from "../channel-row.ts";
import { refusal } from "../../../shared/roam.ts";
import type { ChannelId, ChannelSummary } from "../contract.ts";

const CHANNEL = "c1" as ChannelId;

it("of two at once, the slower publication never takes the row back", async () => {
	let stored = 1;
	let said: ChannelSummary | null = null;
	const touchedAt = ids.epochMs(0);
	const publish = inTurn();
	await Effect.runPromise(
		Effect.gen(function* () {
			const slow = yield* Deferred.make<void>();
			const rows = ChannelRows.of({
				spoken: Effect.succeed([CHANNEL]),
				newest: () => Effect.sync(() => ({ n: stored, at: ids.epochMs(stored) })),
				needsYou: () => Effect.succeed(0),
				said: () => Effect.sync(() => ({ summary: said, touchedAt })),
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

it("a channel that fails at the start is reported, and those after it are published", async (t) => {
	const reported = t.mock.method(console, "error", () => {});
	const said: string[] = [];
	const rows = ChannelRows.of({
		spoken: Effect.succeed(["bad", "good"] as ChannelId[]),
		newest: () => Effect.succeed({ n: 1, at: ids.epochMs(1) }),
		said: (channel) =>
			channel === "bad"
				? Effect.fail(refusal("unreadable"))
				: Effect.succeed({ summary: null, touchedAt: ids.epochMs(0) }),
		needsYou: () => Effect.succeed(0),
		say: (channel) => Effect.sync(() => void said.push(channel)),
	});
	await Effect.runPromise(publishAll(inTurn()).pipe(Effect.provideService(ChannelRows, rows)));
	assert.deepEqual(said, ["good"]);
	assert.equal(reported.mock.callCount(), 1);
});

it("nothing is said of a channel that has no row: it is archived, or gone", async () => {
	const rows = ChannelRows.of({
		spoken: Effect.succeed([CHANNEL]),
		newest: () => Effect.succeed({ n: 1, at: ids.epochMs(1) }),
		needsYou: () => Effect.succeed(0),
		said: () => Effect.undefined,
		say: () => Effect.die(new Error("said")),
	});
	await Effect.runPromise(inTurn()(CHANNEL).pipe(Effect.provideService(ChannelRows, rows)));
});

it("a run that waits for a person is told, and moves the channel in no list", async () => {
	let told: { readonly summary: ChannelSummary; readonly touchedAt: number } | undefined;
	const touchedAt = ids.epochMs(5);
	const rows = ChannelRows.of({
		spoken: Effect.succeed([CHANNEL]),
		newest: () => Effect.succeed({ n: 1, at: ids.epochMs(1) }),
		needsYou: () => Effect.succeed(2),
		said: () => Effect.succeed({ summary: { newest: 1, needsYou: 0 }, touchedAt }),
		say: (_channel, summary, at) => Effect.sync(() => void (told = { summary, touchedAt: at })),
	});
	await Effect.runPromise(inTurn()(CHANNEL).pipe(Effect.provideService(ChannelRows, rows)));
	assert.deepEqual(told, { summary: { newest: 1, needsYou: 2 }, touchedAt });
});
