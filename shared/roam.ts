// The bridge between Effect and Pi Roam, for any facet. Pi Roam hands a call a `Context` (its cancellation and trace)
// and takes a promise back, rejected with a refusal whose words the person reads. `runRoam` runs an Effect as such a
// call; `fromRoam` makes a call of Pi Roam's an Effect, within the context of the run it is in.
import {
	BACKGROUND_CONTEXT,
	type Context as CallContext,
	forbidden,
	invalid,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The context of the Pi Roam call an Effect runs in: `runRoam` sets it. */
export const RoamContext = Context.Reference<CallContext>("regolith/RoamContext", {
	defaultValue: () => BACKGROUND_CONTEXT,
});

/** A call of Pi Roam's that failed, or a refusal of our own (`refusal`, `denial`). `cause` is what Pi Roam gets to read. */
export class RoamError extends Schema.TaggedError<RoamError, { readonly brand: unique symbol }>()("RoamError", {
	cause: Schema.Defect(),
}) {}

/** A refusal: `text` for logs and agents, `details.message` (a catalog's `message()`) for the person. */
export function refusal(text: string, details?: Parameters<typeof invalid>[2]): RoamError {
	return new RoamError({ cause: invalid("args", text, details) });
}

/** A "you may not": as `refusal`, for a caller without the role or the right. */
export function denial(text: string, details?: Parameters<typeof forbidden>[1]): RoamError {
	return new RoamError({ cause: forbidden(text, details) });
}

/** A call of Pi Roam's as an Effect. Interrupting the Effect aborts the call. */
export const fromRoam = Effect.fnUntraced(function* <A>(call: (ctx: CallContext) => Promise<A>) {
	const ctx = yield* RoamContext;
	return yield* Effect.tryPromise({
		try: (signal) => call(withAbortSignal(signal, ctx)),
		catch: (cause) => new RoamError({ cause }),
	});
});

/**
 * Runs `effect` as the Pi Roam call `ctx` is of: what a method, a hook or `useAction` returns. The caller's abort
 * interrupts it. It rejects with the error Pi Roam knows, never with Effect's wrapping of it, so a refusal keeps its
 * code and its words. A plugin's own errors have to be made a `refusal` first: the type takes no other.
 */
export async function runRoam<A>(effect: Effect.Effect<A, RoamError>, ctx: CallContext): Promise<A> {
	const exit = await Effect.runPromiseExit(Effect.provideService(effect, RoamContext, ctx), {
		signal: ctx.abortSignal,
	});
	if (Exit.isSuccess(exit)) return exit.value;
	const failed = Cause.findErrorOption(exit.cause);
	if (Option.isSome(failed)) throw failed.value.cause;
	if (Cause.hasInterruptsOnly(exit.cause)) ctx.abortSignal?.throwIfAborted();
	throw Cause.squash(exit.cause);
}
