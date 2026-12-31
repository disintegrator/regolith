// Only the server, after checking the person's access. The worker checks the conversation and the agents' own
// access again on every read, even for a cached stack.
import { allow, constant, defineFacet, deny, type NativeWatchable, withCancel } from "@earendil-works/pi-roam/v1";
import { type ExecutionEnv, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { denial, fromRoam, refusal, runRoam } from "../../shared/roam.ts";
import { valuesOf } from "../../shared/watching.ts";
import { Probe, type Pull, type Where } from "./contract.ts";
import { Commands } from "./discovery.ts";
import { readCheckout } from "./read-checkout.ts";

export default defineFacet((host) => {
	host.serve(
		Probe,
		(where, _principal, _admitted, own) => {
			const harness = own.registry(SessionHarness);
			const read = readCheckout();
			const gate = Semaphore.makeUnsafe(1);
			const inspect = Effect.fnUntraced(function* (history: readonly Pull[], force = false) {
				const env = yield* environment(harness, where);
				return yield* read(history, force).pipe(Effect.provideService(Commands, commands(env, where.folder)));
			});
			return {
				inspect: ({ history, force }, ctx) =>
					runRoam(
						gate.withPermit(inspect(history, force)).pipe(
							Effect.timeoutOrElse({
								duration: "15 seconds",
								orElse: () => Effect.fail(refusal("bearing: checkout inspection timed out")),
							}),
						),
						ctx,
					),
			};
		},
		{
			linger: 60_000,
			admit: ({ session }, principal, own) =>
				constant(
					principal.kind === "server" && session === own.registry(WorkerRuntime).value.session
						? allow({})
						: deny("bearing: only the server can inspect this session"),
				),
		},
	);
});

const environment = Effect.fnUntraced(function* (harness: NativeWatchable<OpenHarness | undefined>, where: Where) {
	const open = yield* valuesOf(harness).pipe(
		Stream.filter((value) => value !== undefined),
		Stream.runHead,
		Effect.flatMap(
			Option.match({ onNone: () => Effect.fail(refusal("bearing: session unavailable")), onSome: Effect.succeed }),
		),
	);
	yield* fromRoam((ctx) => open.ready(ctx));
	const location = yield* fromRoam((ctx) => open.location(where.conversation, ctx));
	if (location?.machine !== where.machine || location.folder !== where.folder)
		return yield* denial("bearing: conversation does not work here");
	const env = yield* fromRoam((ctx) => open.env(location, ctx));
	return env ?? (yield* denial("bearing: machine unavailable"));
});

const FAILED = { code: -1, stdout: "" };

/** No shell or terminal. Keep gh-stack's JSON separate from progress messages on stderr. */
function commands(env: ExecutionEnv, cwd: string) {
	return Commands.of({
		run: (args: readonly string[]) =>
			fromRoam(async (ctx) => {
				const run = withCancel(ctx);
				let stdout = "";
				let cut = false;
				const result = await env.exec(
					args,
					{
						cwd,
						timeout: 5,
						env: {
							GH_PROMPT_DISABLED: "1",
							GH_PAGER: "cat",
							GH_NO_UPDATE_NOTIFIER: "1",
							GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
							GIT_OPTIONAL_LOCKS: "0",
							GIT_NO_LAZY_FETCH: "1",
							GIT_TERMINAL_PROMPT: "0",
							GIT_PAGER: "cat",
						},
						onOutput: (text, _ctx, info) => {
							if (cut || info.stream === "stderr") return;
							if (stdout.length + text.length > 1024 * 1024) {
								cut = true;
								run.cancel(new Error("bearing: command output too large"));
								return;
							}
							stdout += text;
						},
					},
					run.context,
				);
				return result.ok && !cut ? { code: result.value.exitCode, stdout } : FAILED;
			}).pipe(Effect.orElseSucceed(() => FAILED)),
	});
}
