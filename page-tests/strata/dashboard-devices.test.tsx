// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import type { ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import type { DashboardResult } from "../../plugins/strata/contract.ts";
import type { DashboardCalls } from "../../plugins/strata/dashboard-view.tsx";
import { fixture, press } from "./dashboard-fixture.tsx";

// Simulate the other screen's server deliveries, never a second source. Leave replies
// under test control even on abort to exercise cancellation racing a late response.
type Delivery = Awaited<ReturnType<NonNullable<DashboardCalls["followDashboard"]>>>;
const waiting = "Live on another screen · Waiting for next update";
async function waitingScreen(page: ComponentPage) {
	await page.screen.findByText(waiting);
	await page.screen.findByText(/This screen will show the next refresh without extra source requests/);
	assert.equal(document.querySelectorAll("[data-strata-waiting]").length, 2);
	assert.ok(!page.screen.queryByText("Reading dashboard…"));
	assert.equal(document.querySelector("[data-strata-plot]"), null);
}
async function visiting(following = true, skew = 0) {
	const approved: string[] = [];
	const requests: { id: string; signal: AbortSignal; reply: PromiseWithResolvers<Delivery> }[] = [];
	const local = await fixture(60, true, true, {
		approveDashboardVisit: async ({ plan }) => {
			approved.push(plan.id);
			return { id: plan.id, following };
		},
		followDashboard: ({ id }, ctx) => {
			const signal = ctx.abortSignal;
			assert.ok(signal);
			const reply = Promise.withResolvers<Delivery>();
			requests.push({ id, signal, reply });
			return reply.promise;
		},
	});
	const { page, state, now, result } = local;
	const next = async (n: number, id = "grant-1") => {
		await waitFor(() => assert.equal(requests.length, n, `follow request ${n}`));
		const request = requests[n - 1];
		assert.equal(request.id, id);
		assert.ok(!request.signal.aborted);
		return request;
	};
	const serverTime = () => epochOf(now() + skew);
	const snapshotAtServer = (value: number) => {
		const createdAt = serverTime();
		const snapshot = result(15, epochOf(Math.floor(createdAt / 60000) * 60000));
		snapshot.createdAt = createdAt;
		snapshot.panels[0].series[0].samples[0].value = value;
		return snapshot;
	};
	const deliver = (value: number): Delivery => {
		const serverNow = serverTime();
		return { snapshot: snapshotAtServer(value), nextAt: epochOf(serverNow + 60000), serverNow };
	};
	await press(page, "Live dashboard");
	if (following) {
		await waitingScreen(page);
		await next(1);
		assert.deepEqual(state.reads, []);
	}
	assert.deepEqual(state.autoApproved, []);
	return { ...local, approved, requests, next, deliver, serverTime, snapshotAtServer };
}
const reading = () =>
	document.querySelector<HTMLElement>('[data-strata-panel="samples-east"] [data-strata-plot]')?.ariaValueText;
const plotted = async (value: number) =>
	waitFor(() => assert.ok(reading()?.endsWith(`${value} count`), `plotted ${value}: ${reading()}`));

it("follows successive updates then takes over at the server deadline despite a slow device clock", async () => {
	const { page, state, advance, approved, next, deliver, requests, scheduled, now, serverTime, snapshotAtServer } =
		await visiting(true, 120000);
	advance(60000);
	await page.loaded();
	assert.equal(requests.length, 1);
	requests[0].reply.resolve(deliver(701));
	await plotted(701);
	await page.screen.findByText("Live");
	assert.ok(!page.screen.queryByText(waiting));
	const second = await next(2);
	advance(60000);
	const latest = deliver(702);
	second.reply.resolve(latest);
	await plotted(702);
	const third = await next(3);
	assert.deepEqual(state.reads, []);
	const localDue = now() + 60000;
	advance(23000); // The primary exits partway through its interval.
	third.reply.resolve({ snapshot: null, nextAt: latest.nextAt, serverNow: serverTime() });
	await waitFor(() => assert.ok(scheduled(localDue), "handoff scheduled for server deadline"));
	advance(36999);
	await page.loaded();
	assert.deepEqual(state.reads, []);
	assert.match(reading() ?? "", /702 count/);
	const pending = Promise.withResolvers<DashboardResult>();
	state.answer = () => pending.promise;
	advance(1);
	await waitFor(() => assert.deepEqual(state.reads, ["grant-1"]));
	advance(60000);
	await page.loaded();
	assert.equal(state.reads.length, 1, "one source request in flight");
	pending.resolve(snapshotAtServer(703));
	await plotted(703);
	state.answer = async () => snapshotAtServer(704);
	advance(59999);
	await page.loaded();
	assert.equal(state.reads.length, 1);
	advance(1);
	await waitFor(() => assert.deepEqual(state.reads, ["grant-1", "grant-1"]));
	assert.deepEqual(approved, ["grant-1"]);
	assert.equal(requests.length, 3, "no more follower calls after promotion");
});

it("aborts a waiting follower on hide and ignores the old reply after a fresh visit", async () => {
	const { page, requests, next, state, deliver, approved, advance } = await visiting();
	const first = requests[0];
	window.dispatchEvent(new PageTransitionEvent("pagehide"));
	await waitFor(() => assert.ok(first.signal.aborted, "pending follow cancelled"));
	assert.ok(state.leases[0].aborted);
	assert.deepEqual(state.revoked, ["grant-1"]);
	advance(120000);
	await page.loaded();
	assert.equal(requests.length, 1);
	window.dispatchEvent(new PageTransitionEvent("pageshow"));
	const second = await next(2, "grant-2");
	first.reply.resolve(deliver(801));
	await page.loaded();
	assert.equal(reading(), undefined);
	await waitingScreen(page);
	second.reply.resolve(deliver(802));
	await plotted(802);
	assert.deepEqual(approved, ["grant-1", "grant-2"]);
	assert.deepEqual(state.reads, []);
});

it("pauses a follower without losing its last result and still clears it on permission loss", async () => {
	const { page, state, advance, requests, next, deliver } = await visiting();
	requests[0].reply.resolve(deliver(901));
	await plotted(901);
	const pending = await next(2);
	await press(page, "Pause");
	await page.screen.findByText("Paused");
	assert.ok(pending.signal.aborted);
	assert.deepEqual(state.paused, ["grant-1"]);
	pending.reply.resolve(deliver(902));
	advance(60000);
	await page.loaded();
	assert.match(reading() ?? "", /901 count/);
	assert.equal(requests.length, 2);
	state.current = false;
	advance(1000);
	await page.screen.findByText(/Couldn’t verify access/);
	assert.equal(reading(), undefined);
	assert.deepEqual(state.revoked, ["grant-1"]);
	assert.deepEqual(state.reads, []);
});

it("cancels promotion before the first update if paused while waiting for the source deadline", async () => {
	// With this laptop two minutes fast, treating nextAt as a local timestamp would start an immediate read.
	const { page, requests, advance, state, serverTime, next, approved } = await visiting(true, -120000);
	const serverNow = serverTime();
	requests[0].reply.resolve({ snapshot: null, nextAt: epochOf(serverNow + 45000), serverNow });
	await page.screen.findByText("Waiting for next update");
	await press(page, "Pause");
	await page.screen.findByRole("button", { name: "Resume" });
	advance(90000);
	await page.loaded();
	assert.deepEqual(state.reads, []);
	assert.equal(requests.length, 1);
	await press(page, "Resume");
	await next(2, "grant-2");
	assert.deepEqual(approved, ["grant-1", "grant-2"]);
	assert.deepEqual(state.reads, []);
});

for (const failure of ["access loss", "failed follow", "mismatched snapshot"] as const) {
	it(`stops a follower on ${failure} without retry or local source fallback`, async () => {
		const { page, requests, advance, state, next, deliver, approved } = await visiting();
		requests[0].reply.resolve(deliver(611));
		await plotted(611);
		const pending = await next(2);
		if (failure === "access loss") {
			state.current = false;
			advance(1000);
			await page.screen.findByText(/Couldn’t verify access/);
			assert.ok(pending.signal.aborted);
			pending.reply.resolve(deliver(612));
		} else if (failure === "failed follow") pending.reply.reject(new Error("private-follower-failure"));
		else {
			advance(60000);
			const invalid = deliver(613);
			invalid.snapshot!.panels[0].id = "different-panel";
			pending.reply.resolve(invalid);
		}
		await waitFor(() => assert.deepEqual(state.revoked, ["grant-1"]));
		assert.ok(state.leases[0].aborted);
		window.dispatchEvent(new PageTransitionEvent("pagehide"));
		window.dispatchEvent(new PageTransitionEvent("pageshow"));
		advance(300000);
		await page.loaded();
		assert.equal(reading(), undefined);
		assert.doesNotMatch(document.body.textContent ?? "", /private-follower-failure/);
		assert.deepEqual(approved, ["grant-1"]);
		assert.equal(requests.length, 2);
		assert.deepEqual(state.reads, []);
		assert.deepEqual(state.autoApproved, []);
	});
}

it("reads immediately for a primary receipt without starting a follower", async () => {
	const { page, state, approved, requests } = await visiting(false);
	await page.screen.findByText("Live");
	assert.deepEqual(approved, ["grant-1"]);
	assert.deepEqual(state.reads, ["grant-1"]);
	assert.equal(requests.length, 0);
});

it("falls back to v7 approval if the server cannot follow a dashboard", async () => {
	const { page, state } = await fixture(60, true, true, {
		approveDashboardVisit: async () => assert.fail("incomplete follower protocol"),
	});
	await press(page, "Live dashboard");
	await page.screen.findByText("Live");
	assert.deepEqual(state.autoApproved, ["grant-1"]);
	assert.deepEqual(state.reads, ["grant-1"]);
});
