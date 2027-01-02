// Server only, after the person explicitly enabled a visible dashboard. A reference
// to SessionStart keeps the worker up; it grants no access to MCP and starts no turn.
import { type SessionId, until } from "@earendil-works/pi-roam/v1";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SessionStart } from "@earendil-works/pi-roam/v1/sessions";
import * as Effect from "effect/Effect";
import { fromRoam, type RoamError } from "../../../shared/roam.ts";
import { unavailable } from "./dashboard-mailbox.ts";

// Keep the root inside the cancellable page method. Recheck even during cold
// startup. Losing the worker ends this lease; never wait for it to reconnect.
export const holdDashboardWorker = Effect.fnUntraced(function* (
	host: ServerRuntime["host"],
	session: SessionId,
	authorized: Effect.Effect<void, RoamError>,
) {
	const check = authorized.pipe(Effect.timeoutOrElse({ duration: 5000, orElse: unavailable }));
	yield* check;
	const hold = fromRoam((call) =>
		host.root(async (root) => {
			root.abortSignal?.throwIfAborted();
			const worker = await root.get(SessionStart, { session }, { readyTimeout: 20_000 });
			await until(worker.state, (state) => state.kind !== "live", root);
		}, call),
	).pipe(Effect.andThen(Effect.fail(unavailable())));
	const guard = Effect.forever(Effect.sleep(3000).pipe(Effect.andThen(check)));
	return yield* Effect.raceFirst(hold, guard).pipe(Effect.mapError(unavailable));
});
