// What a call does once it has stored something: to its end, also when the caller goes away; and what fails then is
// reported, since nobody waits for it any more.
import { BACKGROUND_CONTEXT, reportError } from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import { RoamContext, type RoamError } from "../../shared/roam.ts";

/** Runs `effect` to its end once it is begun, its calls of Pi Roam's not the caller's to abort. */
export const background = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
	effect.pipe(Effect.provideService(RoamContext, BACKGROUND_CONTEXT), Effect.uninterruptible);

/** Runs `effect`, whose failure is reported as `what`'s and passed over. */
export const reported = <R>(what: string, effect: Effect.Effect<void, RoamError, R>): Effect.Effect<void, never, R> =>
	effect.pipe(
		Effect.catch(({ cause }) => Effect.sync(() => reportError(`channels: ${what}`, cause, BACKGROUND_CONTEXT))),
	);
