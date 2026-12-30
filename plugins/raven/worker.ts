// Raven on a session's worker: the `raven host` program where a conversation works, for the pane (through the plugin's
// server) and for the agents' tools.
import { allow, constant, contribute, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { MachineProcesses } from "@earendil-works/pi-roam/v1/worker/environments";
import { HeldThings, SessionHarness, switchedTools, switchesTools } from "@earendil-works/pi-roam/v1/worker/harness";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { fromRoam, runRoam } from "../../shared/roam.ts";
import { DESCRIPTION, INSTRUCTIONS, ravenTools } from "./agent-tools.ts";
import { RAVEN_SWITCHES, RavenTools } from "./contract.ts";
import { environmentAt, openHarness, placeAt, PlaceHost } from "./host-places.ts";
import { Host } from "./own.ts";
import { GRACE_MS } from "./pace.ts";
import { ravenPlugin } from "./plugin.ts";
import { elsewhere, HostPlace, ravenHost } from "./raven-host.ts";

export default defineFacet((host, self) => {
	host.serve(
		PlaceHost,
		(where, own) => {
			const harness = own.registry(SessionHarness);
			const place = placeAt(where, {
				harness,
				held: own.registry(HeldThings),
				processes: own.registry(MachineProcesses),
			});
			const program = own.open(
				(ctx) =>
					runRoam(
						Effect.gen(function* () {
							const scope = yield* Scope.make();
							const { call } = yield* ravenHost.pipe(
								Effect.provideService(Scope.Scope, scope),
								Effect.provideService(HostPlace, place),
							);
							return { call, scope };
						}),
						ctx,
					),
				({ scope }, _reason, ctx) => runRoam(Scope.close(scope, Exit.void), ctx),
			);
			return {
				call: ({ method, input }, ctx) =>
					runRoam(
						// At each call, not only at the start: the agents may have lost the machine since.
						environmentAt(where, harness).pipe(Effect.andThen(program.value.call(method, input))),
						ctx,
					),
			};
		},
		{ linger: GRACE_MS },
	);
	host.serve(
		Host,
		({ conversation, machine, folder }, _principal, _admitted, own) => {
			const harness = own.registry(SessionHarness);
			// Held as long as the pane is open: the program stays between its calls.
			const program = own.get(PlaceHost, { machine, folder });
			return {
				call: (args, ctx) =>
					runRoam(
						Effect.gen(function* () {
							const open = yield* openHarness(harness);
							// A worker that has just started doesn't know yet where its conversations work.
							yield* fromRoam((within) => open.ready(within));
							const at = yield* fromRoam((within) => open.location(conversation, within));
							if (at?.machine !== machine || at.folder !== folder) return yield* elsewhere();
							return yield* fromRoam((within) => program.call(args, within));
						}),
						ctx,
					),
			};
		},
		{
			// The server asks for a person whose rights it checked. Nobody else has a reason to.
			admit: ({ session }, principal, own) =>
				constant(
					principal.kind === "server" && session === own.registry(WorkerRuntime).value.session
						? allow({})
						: deny("raven: only the plugin's server asks here"),
				),
		},
	);
	switchesTools(self, RavenTools, {
		description: DESCRIPTION,
		instructions: INSTRUCTIONS,
		names: RAVEN_SWITCHES,
		seed: "Raven",
	});
	contribute(host, ravenPlugin.id("agent"), (own) => {
		const harness = own.registry(SessionHarness);
		switchedTools(
			own,
			RavenTools,
			ravenTools(async (conversation, context) => harness.value?.location(conversationKey(conversation), context)),
		);
	});
});
