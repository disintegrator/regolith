import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, forbidden, isChordError, withCancel } from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import { denial, fromRoam, refusal, RoamContext, runRoam } from "../roam.ts";

it("answers the Effect's value, run in the call's context", async () => {
	const { context } = withCancel(BACKGROUND_CONTEXT);
	assert.equal(await runRoam(RoamContext, context), context);
	assert.equal(await runRoam(Effect.succeed(3), context), 3);
});

it("rejects with the very error a call of Pi Roam's failed with", async () => {
	const error = forbidden("labels: not yours");
	const call = fromRoam(() => Promise.reject(error));
	await assert.rejects(runRoam(call, BACKGROUND_CONTEXT), (thrown) => thrown === error);
});

it("catches a call that throws before it answers a promise", async () => {
	const error = new Error("at once");
	const call = fromRoam(() => {
		throw error;
	});
	await assert.rejects(runRoam(call, BACKGROUND_CONTEXT), (thrown) => thrown === error);
});

it("rejects with a refusal of our own, its words for the person kept", async () => {
	const details = { message: { key: "notConnected" } };
	await assert.rejects(runRoam(Effect.fail(refusal("labels: no link", details)), BACKGROUND_CONTEXT), (thrown) => {
		assert.ok(isChordError(thrown, "invalid"));
		assert.equal(thrown.message, "labels: no link");
		assert.deepEqual(thrown.details, details);
		return true;
	});
});

it("rejects with a denial as `forbidden`", async () => {
	await assert.rejects(runRoam(Effect.fail(denial("labels: not yours")), BACKGROUND_CONTEXT), (thrown) =>
		isChordError(thrown, "forbidden"),
	);
});

it("rejects with a defect as it was thrown", async () => {
	const defect = new TypeError("a bug");
	await assert.rejects(runRoam(Effect.die(defect), BACKGROUND_CONTEXT), (thrown) => thrown === defect);
});

it("aborts the call that is out when its caller aborts, and rejects with the caller's reason", async () => {
	const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
	const started = Promise.withResolvers<AbortSignal>();
	const running = runRoam(
		fromRoam((ctx) => {
			assert.ok(ctx.abortSignal !== undefined);
			started.resolve(ctx.abortSignal);
			return new Promise<never>(() => {});
		}),
		context,
	);
	const signal = await started.promise;
	assert.equal(signal.aborted, false);
	const reason = new Error("gone");
	cancel(reason);
	await assert.rejects(running, (thrown) => thrown === reason);
	assert.equal(signal.aborted, true);
});
