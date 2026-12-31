import {
	defineFacet,
	type Context as Call,
	type Ctx,
	type PiRoamPrincipal,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { fromRoam, refusal, type RoamError, runRoam } from "../../shared/roam.ts";
import { pet, snapshot, type snapshotV1 } from "./contract.ts";
import { type Action, care, initial, type State } from "./game.ts";
import { messages } from "./messages.ts";
import { petPlugin } from "./plugin.ts";

// Thing values need the handler's references as well as the Effect's cancellation.
function handler(ctx: Ctx<PiRoamPrincipal>, call: Call): Ctx<PiRoamPrincipal> {
	return {
		principal: ctx.principal,
		incarnation: ctx.incarnation,
		admittedOrigin: ctx.admittedOrigin,
		get: ctx.get.bind(ctx),
		trace: ctx.trace.bind(ctx),
		abortSignal: call.abortSignal,
		telemetry: call.telemetry,
		value: call.value.bind(call),
	};
}

const garden = petPlugin.thingValue(pet, "garden", {
	version: 2,
	schema: snapshot,
	empty: initial(0),
	// Migration is pure. Existing needs keep ticking, but damage starts only
	// after the first successful care commits a v2 timestamp.
	migrate: (old) => ({ ...(old as Static<typeof snapshotV1>), health: 100, grace: true }),
});

class Garden extends Context.Service<
	Garden,
	{
		readonly update: (change: (current: State) => State) => Effect.Effect<null, RoamError>;
	}
>()("regolith/pet/Garden") {}

const tend = Effect.fn("Pet.tend")(function* (action: Action, confirmDeath = false) {
	const store = yield* Garden;
	const now = yield* Clock.currentTimeMillis;
	return yield* store.update((current) => {
		const next = care(current, action, now);
		// Abort the synchronous transaction if the action is no longer possible.
		if (next === current)
			throw refusal("pet: care unavailable", { message: messages.message("careUnavailable") }).cause;
		if (next.health === 0 && !confirmDeath)
			throw refusal("pet: confirm death", { message: messages.message("confirmDeathRequired") }).cause;
		return next;
	});
});

export default defineFacet((host) => {
	thingServer(host, pet, {
		values: [garden],
		accepts: {
			1: {
				state: { snapshot: ({ health: _health, grace: _grace, ...old }) => old },
				methods: { care: { args: ({ action }) => ({ action }) } },
			},
		},
		making: async ({ thing }, ctx) => {
			await runRoam(
				Effect.flatMap(Clock.currentTimeMillis, (now) =>
					fromRoam((call) => garden.start(thing, initial(now), handler(ctx, call))),
				),
				ctx,
			);
		},
		implement: ({ thing, self }) => {
			const saved = garden.at(self, thing);
			return {
				snapshot: () => saved.value,
				care: ({ action, confirmDeath }, ctx) => {
					const store = Garden.of({
						update: (change) => fromRoam((call) => saved.update(change, handler(ctx, call))),
					});
					return runRoam(Effect.provideService(tend(action, confirmDeath), Garden, store), ctx);
				},
			};
		},
	});
});
