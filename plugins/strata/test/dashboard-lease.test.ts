// Pi's testHarness stands in for the sessions facet and doesn't serve SessionStart.
// Exercise the real Chord cold route instead. This worker has only SessionStart:
// no conversation, no harness, no MCP capability and no model.
import assert from "node:assert/strict";
import { it } from "node:test";
import {
	allow,
	BACKGROUND_CONTEXT as context,
	constant,
	createHost,
	defineFacet,
	memoryLinkPair,
	type PiRoamPrincipal,
	Server,
	Session,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { SessionStart } from "@earendil-works/pi-roam/v1/sessions";
import { ids, within } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { fromRoam, runRoam, refusal } from "../../../shared/roam.ts";
import { holdDashboardWorker } from "../source/dashboard-lease.ts";

it("only authorization opens a cold session; cancelling the visible lease releases its only worker hold", async (t) => {
	const errors: unknown[] = [];
	const onError = (error: unknown) => errors.push(error);
	const session = ids.session("trial");
	const server = createHost<PiRoamPrincipal>({ address: Server(), principal: { kind: "server" }, onError });
	let starts = 0;
	const started = Promise.withResolvers<ReturnType<typeof createHost<PiRoamPrincipal>>>();
	server.route(
		Session,
		{
			authorize: (principal) => principal.kind === "server",
			resolve: async (address) => {
				starts++;
				const principal = { kind: "worker", session } as const;
				const worker = createHost<PiRoamPrincipal>({ address, principal, onError });
				t.after(() => worker.close(context));
				const [up, link] = memoryLinkPair();
				worker.connect(up, { principal: { kind: "server" }, trusted: true }, context);
				await worker.load(
					[
						{
							name: "pi.sessions",
							facet: defineFacet((host) =>
								host.serve(SessionStart, () => ({}), { admit: () => constant(allow({})) }),
							),
						},
					],
					context,
				);
				started.resolve(worker);
				return { link, principal, trusted: true };
			},
		},
		context,
	);
	await server.load([], context);
	t.after(() => server.close(context));
	await assert.rejects(runRoam(holdDashboardWorker(server, session, Effect.fail(refusal("not enabled"))), context));
	assert.equal(starts, 0);
	const stop = new AbortController();
	const held = runRoam(holdDashboardWorker(server, session, Effect.void), withAbortSignal(stop.signal, context));
	const done = assert.rejects(held);
	const worker = await Promise.race([started.promise, held]);
	const holds = worker.references(SessionStart);
	await until(holds, (rows) => rows.length > 0, within("worker held", context));
	assert.equal(holds.value.length, 1);
	assert.equal(holds.value[0]?.params.session, session);
	assert.equal(holds.value[0]?.principal?.kind, "server");
	stop.abort();
	await done;
	await until(holds, (rows) => rows.length === 0, within("worker released", context));
	// Reopening after a hide is a separate lease. Revoke while the viewer is
	// still present: the server must drop even a healthy worker without a query.
	let checks = 0;
	const authorized = Effect.suspend(() => (++checks === 1 ? Effect.void : Effect.fail(refusal("revoked"))));
	await runRoam(
		Effect.gen(function* () {
			const lease = yield* Effect.forkChild(Effect.flip(holdDashboardWorker(server, session, authorized)));
			yield* fromRoam((call) => until(holds, (rows) => rows.length === 1, within("worker held again", call)));
			yield* TestClock.adjust("4 seconds");
			yield* Fiber.join(lease);
		}).pipe(Effect.provide(TestClock.layer())),
		context,
	);
	assert.equal(checks, 2);
	await until(holds, (rows) => rows.length === 0, within("worker released after revocation", context));
	assert.equal(starts, 1);
	assert.deepEqual(errors, []);
});
