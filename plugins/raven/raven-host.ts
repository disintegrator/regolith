// The `raven host` program of one place (a folder on a machine) on a session's worker: started at the first call, shared
// by every call, and started again at the next call after it ended. Whatever ends it (the place, the program itself, an
// answer nobody can read) refuses the calls under way: none is made twice.
import { BACKGROUND_CONTEXT, type Context as CallContext, withCancel } from "@earendil-works/pi-roam/v1";
import type { MachineProcess, MachineProcessOptions } from "@earendil-works/pi-roam/v1/worker/environments";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as RcRef from "effect/RcRef";
import * as Schema from "effect/Schema";
import { refusal, RoamContext, RoamError } from "../../shared/roam.ts";
import { answerReader, REQUEST_MAX, requestLine } from "./host-wire.ts";
import { messages } from "./messages.ts";

/** The place a program runs at. */
export class HostPlace extends Context.Service<
	HostPlace,
	{
		/** Makes ready to start a program here; refused where the agents may not work now. */
		readonly starter: Effect.Effect<
			(options: MachineProcessOptions, context: CallContext) => Promise<MachineProcess>,
			RoamError
		>;
		/** Settles once the agents no longer work here. */
		readonly left: Effect.Effect<void, RoamError>;
	}
>()("regolith.raven/HostPlace") {}

export const PROGRAM = ["raven", "host"] as const;
/** The version of the protocol this plugin speaks. */
export const VERSION = 1;

/** How long the program may take to start, and then to say its version. */
const START_LIMIT = "30 seconds";
/** How long one call may take. Finding where something is defined may first wait for a language server. */
const CALL_LIMIT = "2 minutes";
/** How long the program has to end once its input is closed, before it and what it started are killed. */
const STOP_LIMIT = "3 seconds";
const CALLS_MAX = 64;
/** How much of the end of the program's error output a refusal quotes. */
const COMPLAINT_MAX = 2_000;

const Hello = Schema.Struct({ version: Schema.Literal(VERSION) });

/** A running program: `call` asks it, `over` says whether it ended. */
type Running = {
	readonly call: (method: string, input: unknown) => Effect.Effect<unknown, RoamError>;
	readonly over: () => boolean;
};

export type RavenHost = Pick<Running, "call">;

/** The program at `HostPlace`, stopped with the scope. */
export const ravenHost = Effect.gen(function* () {
	const scope = yield* Effect.scope;
	// Kept until it ends or the scope does, whether or not a call is under way.
	const shared: RcRef.RcRef<Running, RoamError> = yield* RcRef.make({
		acquire: startHost((ended) =>
			// In the outer scope: the program's own ends with it, and can't wait for itself.
			ended.pipe(
				Effect.andThen(Effect.suspend(() => RcRef.invalidate(shared))),
				Effect.forkIn(scope),
				Effect.asVoid,
			),
		),
		idleTimeToLive: "Infinity",
	});
	const running = Effect.gen(function* () {
		const found = yield* RcRef.get(shared);
		if (!found.over()) return found;
		yield* RcRef.invalidate(shared);
		return yield* RcRef.get(shared);
	});
	return {
		call: (method, input) =>
			running.pipe(
				Effect.flatMap((host) => host.call(method, input)),
				Effect.scoped,
			),
	} satisfies RavenHost;
	// In no caller's context: the program outlives the call that started it.
}).pipe(Effect.provideService(RoamContext, BACKGROUND_CONTEXT));

/** Starts the program and waits until it speaks; `onEnd` is handed what settles when it is over. */
const startHost = Effect.fnUntraced(function* (onEnd: (ended: Effect.Effect<void>) => Effect.Effect<void>) {
	const place = yield* HostPlace;
	const pending = new Map<number, Deferred.Deferred<unknown, RoamError>>();
	const ended = Deferred.makeUnsafe<never, RoamError>();
	const end = (why: RoamError) => void Deferred.doneUnsafe(ended, Exit.fail(why));
	let complaint = "";
	let exited = false;
	const quoted = () => (complaint.trim() === "" ? "" : `: ${complaint.trim()}`);
	const decoder = new TextDecoder();

	const start = yield* place.starter;
	const process = yield* startProcess(start, {
		argv: PROGRAM,
		onStdout: answerReader({
			answer: ({ id, outcome }) => {
				const waiting = pending.get(id);
				// Nobody waits any more for a call that was stopped.
				if (waiting === undefined) return;
				Deferred.doneUnsafe(
					waiting,
					Exit.mapError(outcome, (error) => refusal(`raven: ${error}`)),
				);
			},
			broken: () => end(stopped("raven: the program wrote something that is no answer")),
		}),
		onStderr: (bytes) => {
			complaint = (complaint + decoder.decode(bytes, { stream: true })).slice(-COMPLAINT_MAX);
		},
	});
	yield* Effect.addFinalizer(() => Effect.sync(() => end(stopped("raven: the program was stopped"))));
	yield* Effect.promise(() => process.exited.then(noop, noop)).pipe(
		Effect.andThen(
			Effect.sync(() => {
				exited = true;
				end(stopped(`raven: the program ended${quoted()}`));
			}),
		),
		Effect.forkScoped,
	);
	yield* place.left.pipe(Effect.ignore, Effect.andThen(Effect.sync(() => end(elsewhere()))), Effect.forkScoped);
	yield* onEnd(Effect.exit(Deferred.await(ended)).pipe(Effect.asVoid));

	let last = 0;
	const call = Effect.fnUntraced(function* (method: string, input: unknown) {
		if (Deferred.isDoneUnsafe(ended)) return yield* Deferred.await(ended);
		if (pending.size >= CALLS_MAX) return yield* refusal("raven: too many calls at once", BUSY);
		const id = ++last;
		const line = requestLine(id, method, input);
		if (Option.isNone(line)) return yield* refusal(`raven: a request takes at most ${REQUEST_MAX} bytes`);
		const answer = Deferred.makeUnsafe<unknown, RoamError>();
		pending.set(id, answer);
		process.write(line.value);
		return yield* Effect.raceFirst(Deferred.await(answer), Deferred.await(ended)).pipe(
			Effect.ensuring(Effect.sync(() => void pending.delete(id))),
		);
	});

	yield* call("hello", {}).pipe(
		Effect.timeoutOrElse({ duration: START_LIMIT, orElse: () => Effect.fail(late("hello")) }),
		Effect.flatMap(Schema.decodeUnknownEffect(Hello)),
		Effect.catchTag("SchemaError", () => Effect.fail(tooOld("it speaks another version"))),
		// A Raven without `host` says so on its error output and ends.
		Effect.mapError((error) => (exited ? tooOld(complaint.trim() || "it ended at once") : error)),
	);
	return {
		call: (method, input) =>
			call(method, input).pipe(
				Effect.timeoutOrElse({ duration: CALL_LIMIT, orElse: () => Effect.fail(late(method)) }),
			),
		over: () => Deferred.isDoneUnsafe(ended),
	} satisfies Running;
});

/**
 * Starts the program and stops it with the scope: its input is closed, and after `STOP_LIMIT` it is killed with what it
 * started. A start can't be taken back, so one that is still under way when the scope ends is stopped once it is done.
 */
const startProcess = Effect.fnUntraced(function* (
	start: (options: MachineProcessOptions, context: CallContext) => Promise<MachineProcess>,
	options: MachineProcessOptions,
) {
	const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
	const { starting } = yield* Effect.acquireRelease(
		Effect.sync(() => ({ starting: start(options, context) })),
		(started) =>
			Effect.gen(function* () {
				cancel();
				const process = yield* atMost(started.starting.catch(noop));
				if (Option.isNone(process)) {
					void started.starting.then((slow) => slow.close(), noop);
				} else if (process.value !== undefined) {
					process.value.closeStdin();
					yield* atMost(process.value.exited.then(noop, noop));
					// Also after it ended by itself: what a language server left behind is in its group.
					process.value.close();
				}
			}),
	);
	return yield* Effect.tryPromise({
		try: () => starting,
		catch: (error) =>
			refusal(`raven: \`raven host\` could not be started: ${wordsOf(error)}`, {
				message: messages.message("hostMissing"),
			}),
	}).pipe(Effect.timeoutOrElse({ duration: START_LIMIT, orElse: () => Effect.fail(late("start")) }));
});

/** What `promise` answers within `STOP_LIMIT`. Interruptible, or a release would wait for the promise all the same. */
function atMost<A>(promise: Promise<A>) {
	return Effect.promise(() => promise).pipe(Effect.interruptible, Effect.timeoutOption(STOP_LIMIT));
}

/** Where a call finds that the agents don't work at its place now. */
export function elsewhere(): RoamError {
	return refusal("raven: the conversation doesn't work here now, or the agents may not work on this machine", {
		message: messages.message("hostElsewhere"),
	});
}

const BUSY = { message: messages.message("hostBusy") };

function late(what: string): RoamError {
	return refusal(`raven: no answer in time (${what})`, BUSY);
}

function stopped(text: string): RoamError {
	return refusal(`${text}. A change it was asked for may or may not have been made`, {
		message: messages.message("hostStopped"),
	});
}

function tooOld(why: string): RoamError {
	return refusal(`raven: the Raven on this machine can't be used here, update it (${why})`, {
		message: messages.message("hostOld"),
	});
}

function wordsOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function noop(): undefined {}
