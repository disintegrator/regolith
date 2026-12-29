// The plugin on a session's worker: tells the server what only the worker sees of a session a channel started.
import { contribute, defineFacet, SessionRequests } from "@earendil-works/pi-roam/v1";
import { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import * as Effect from "effect/Effect";
import { fromRoam, runRoam } from "../../shared/roam.ts";
import { SessionFacts } from "./own.ts";
import { channelsPlugin } from "./plugin.ts";
import { watchSession, WorkerSession } from "./watching.ts";

export default defineFacet((host) => {
	const work = { seen: 0, told: 0 };
	contribute(host, channelsPlugin.id("teller"), (self) => {
		const { session } = self.registry(WorkerRuntime).value;
		const facts = self.get(SessionFacts, { session });
		const requests = self.get(SessionRequests, { session });
		const here = WorkerSession.of({
			followed: facts.followed,
			harness: self.registry(SessionHarness),
			work,
			openRequests: fromRoam((ctx) => requests.page({ closed: false, limit: 100 }, ctx)).pipe(
				Effect.map(({ rows }) => rows.map(({ request, type }) => ({ request, type }))),
			),
			tell: (now) => Effect.asVoid(fromRoam((ctx) => facts.tell(now, ctx))),
		});
		self.onLive((ctx) => runRoam(Effect.provideService(watchSession, WorkerSession, here), ctx));
	});
});
