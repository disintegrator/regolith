import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { refusal, runRoam, type RoamError } from "../../../shared/roam.ts";
import { BoardKind, type DashboardProposal } from "../contract.ts";
import { ProposalAccess, serveProposals } from "../source/dashboard-proposals.ts";
import { recipe } from "./dashboard-worker-fixture.ts";

function setup() {
	const state: { offer: DashboardProposal | null; failRead: boolean } = { offer: null, failRead: false };
	const access = ProposalAccess.of({
		board: ids.thing("board", BoardKind),
		session: ids.session("sender"),
		person: ids.person("reader"),
		sender: Effect.succeed({ home: "home", revision: 1 }),
		eligible: Effect.succeed(true),
		store: {
			proposal: async () => {
				if (state.failRead) throw new Error("temporary failure");
				return state.offer;
			},
			propose: async ({ offer }) => {
				state.offer = offer;
				return null;
			},
			dismiss: async ({ id }) => {
				if (state.offer?.id === id) state.offer = null;
				return null;
			},
		},
	});
	const service = serveProposals(Effect.succeed(1000));
	function run<A>(effect: Effect.Effect<A, RoamError, ProposalAccess>, override: Partial<typeof access> = {}) {
		return runRoam(Effect.provideService(effect, ProposalAccess, { ...access, ...override }), BACKGROUND_CONTEXT);
	}
	const submit = service.propose({ base: 1, recipe });
	return { state, service, run, submit };
}

it("hides drafts on transient sender, recipient or storage errors without dismissing them", async () => {
	const { service, state, run, submit } = setup();
	assert.equal(await run(submit), null);
	const original = await run(service.read);
	assert.ok(original);
	const failed = Effect.fail(refusal("Temporary failure."));
	assert.equal(await run(service.read, { sender: failed }), null);
	assert.equal(await run(service.read, { eligible: failed }), null);
	state.failRead = true;
	assert.equal(await run(service.read), null);
	state.failRead = false;
	assert.deepEqual(await run(service.read), original);
});

it("withdraws a pending draft on confirmed loss of either party's rights", async () => {
	const { service, run, submit } = setup();
	for (const revoked of [{ sender: Effect.succeed(null) }, { eligible: Effect.succeed(false) }]) {
		assert.equal(await run(submit), null);
		assert.ok(await run(service.read));
		assert.equal(await run(service.read, revoked), null);
		assert.equal(await run(service.read), null);
	}
});

it("checks the recipient again after commit without disclosing delivery to the worker", async () => {
	const { service, run, submit, state } = setup();
	const eligible = Effect.sync(() => state.offer === null);
	assert.equal(await run(submit, { eligible }), null);
	assert.equal(await run(service.read), null);
	assert.equal(await run(submit, { eligible: Effect.succeed(false) }), null);
	assert.equal(await run(service.read), null);
});
