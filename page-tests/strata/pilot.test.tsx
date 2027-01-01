// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor, within } from "@testing-library/dom";
import { BOARD_READ } from "../../plugins/strata/board-view.tsx";
import { type BoardId, BoardKind, BoardView, type PilotPlan } from "../../plugins/strata/contract.ts";
import type { Capture } from "../../plugins/strata/model.ts";
import { type PilotCalls, PrivatePilot } from "../../plugins/strata/pilot-view.tsx";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import facet from "../../plugins/strata/web.tsx";

const facets = [{ name: strataPlugin.name, facet }];
const press = async (page: ComponentPage, name: string) =>
	page.user.click(await page.screen.findByRole("button", { name }));
const disabled = (button: Element) =>
	button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true";

it("offers the local preview but no private pilot, preparation or dispatch on an ordinary board", async () => {
	const page = await componentPage({ facets });
	page.show(await page.make(BoardKind, { name: "Demo", input: {} }), BoardView);
	await page.screen.findByRole("button", { name: "Preview once" });
	await page.loaded();
	assert.ok(!page.screen.queryByRole("button", { name: "Private pilot" }));
	assert.deepEqual(
		page.calls.log.map(({ method }) => method).filter((name) => /pilot/i.test(name)),
		["pilotAvailable"],
	);
});

// A real local board hold and location. The five pilot methods below are entirely in memory;
// no operator directory, credential, broker, transport or address is consulted.
function LocalBoard({ page, thing, calls }: { page: ComponentPage; thing: BoardId; calls: PilotCalls }) {
	const held = useThing(BoardKind, page.team, thing, BOARD_READ);
	if (held.kind !== "ready") return null;
	const { can, data } = held.held;
	const access = can.edit && can.previewOnce;
	return (
		access && (
			<PrivatePilot
				board={{ workspace: page.team, thing }}
				base={data.manifest.revision}
				access={{ ...access, ...calls }}
			/>
		)
	);
}

async function fixture(phone = false) {
	const page = await componentPage({
		facets,
		...(phone ? { language: "de", viewport: { width: 360, height: 720, phone: true } } : {}),
	});
	const thing = await page.make(BoardKind, { name: phone ? "W".repeat(120) : "Demo", input: {} });
	const plan: PilotPlan = {
		id: "opaque-ticket",
		board: thing,
		home: page.team,
		base: 1,
		source: "https.v1",
		origin: "https://" + (phone ? "a".repeat(60) : "counts") + ".invalid",
		revision: "demo.3",
		operation: "event-count.v1",
		service: "sample",
		region: "all",
		stepMs: 60_000,
		buckets: 15,
		timeoutMs: 2000,
		bytes: 1024,
		window: { from: epochOf(60000), to: epochOf(960000) },
		expiresAt: Date.now() + 60_000,
	};
	const snapshot: Capture = {
		id: "opaque-capture",
		revision: plan.base,
		createdAt: epochOf(1000000),
		definition: {
			scope: { window: plan.window, stepMs: plan.stepMs, service: plan.service, region: plan.region },
			panels: [{ id: "events", title: "Event counts", kind: "plot", input: "series" }],
			links: [],
		},
		frames: {
			version: "counts.v1",
			coverage: plan.window,
			truncated: false,
			events: [],
			logs: [],
			spans: [],
			series: [
				{
					id: "counts",
					label: "Events",
					unit: "count",
					aggregation: "count",
					offsetMs: 0,
					stepMs: plan.stepMs,
					samples: Array.from({ length: 15 }, (_, i) => ({
						at: epochOf(plan.window.from + i * plan.stepMs),
						value: i * 11,
					})),
				},
			],
		},
	};
	const state = {
		prepared: [] as number[],
		checks: [] as string[],
		approved: [] as PilotPlan[],
		revoked: [] as string[],
		signal: undefined as AbortSignal | undefined,
		current: true,
		prepare: () => Promise.resolve(plan),
		answer: () => Promise.resolve(snapshot),
	};
	const calls: PilotCalls = {
		pilotAvailable: async () => true,
		preparePilot: ({ base }) => {
			state.prepared.push(base);
			return state.prepare();
		},
		pilotCurrent: async ({ id }) => {
			state.checks.push(id);
			return state.current;
		},
		approvePilot: async ({ plan: approved }, ctx) => {
			state.approved.push(approved);
			state.signal = ctx.abortSignal;
			return { snapshot: await state.answer() };
		},
		revokePilot: async ({ id }) => {
			state.revoked.push(id);
			return null;
		},
	};
	page.render(<LocalBoard page={page} thing={thing} calls={calls} />);
	return { page, plan, snapshot, state };
}

async function review(page: ComponentPage) {
	await press(page, "Private pilot");
	const approve = await page.screen.findByRole("button", { name: "Approve one external read" });
	assert.ok(disabled(approve));
	await page.user.click(page.screen.getByRole("checkbox", { name: "I checked this external request" }));
	return approve;
}

it("requires fresh consent for this exact external plan and only offers to discard the complete private result", async () => {
	const { page, plan, state, snapshot } = await fixture();
	const address = location.href;
	await page.screen.findByRole("button", { name: "Private pilot" });
	assert.deepEqual(state.prepared, []);
	const approve = await review(page);
	const sheet = page.screen.getByRole("dialog", { name: "Private pilot" });
	assert.match(sheet.textContent!, /https:\/\/counts\.invalid.*https\.v1.*Revision demo\.3/);
	assert.match(sheet.textContent!, /Team › Demo.*Revision 1.*event-count\.v1.*GET \/v1\/event-count/);
	assert.match(sheet.textContent!, /15 event counts.*60 seconds.*sample.*all.*No grouping or board filters/);
	assert.match(
		sheet.textContent!,
		/1 external request.*no retries or redirects.*HTTPS timeout: 2 seconds.*1024 response bytes.*Actual cost unknown/,
	);
	assert.match(sheet.textContent!, /Only you.*cannot be saved to the board, shared or sent to an agent/);
	assert.deepEqual(
		Array.from(sheet.querySelectorAll("time"), (time) => Date.parse(time.dateTime)),
		[plan.window.from, plan.window.to, plan.expiresAt],
	);
	assert.ok(!sheet.querySelector("a"));
	for (const id of [plan.id, plan.board, plan.home]) assert.ok(!sheet.textContent!.includes(id));
	assert.deepEqual(state.prepared, [plan.base]);
	assert.deepEqual(state.approved, []);
	assert.ok(state.checks.length > 0 && state.checks.every((id) => id === plan.id));
	approve.focus();
	await page.user.keyboard("{Enter}");
	const table = await within(sheet).findByRole("table");
	const heading = within(sheet).getByRole("heading", { name: "Private event counts" });
	assert.ok(document.activeElement === heading, "keyboard focus on the private result heading");
	assert.deepEqual(
		Array.from(table.querySelectorAll("tbody tr"), (row) => ({
			at: Date.parse(row.querySelector("time")!.dateTime),
			value: Number(row.querySelector("td")!.textContent),
		})),
		snapshot.frames.series[0]!.samples,
	);
	assert.deepEqual(state.approved, [plan]);
	assert.equal(location.href, address);
	assert.ok(!sheet.textContent!.includes(snapshot.id));
	assert.ok(!within(sheet).queryByRole("button", { name: /share|save|ask|approve|retry/i }));
	assert.ok(!within(sheet).queryByRole("checkbox"));
	await press(page, "Discard result");
	await waitFor(() => assert.deepEqual(state.revoked, [plan.id]));
	await page.loaded();
	assert.ok(!page.screen.queryByRole("table"));
	assert.ok(!page.screen.queryByRole("button", { name: "Private pilot" }));
	assert.ok(!page.calls.log.some(({ method }) => /pilot|once|poll|freeze|ask|submit/i.test(method)));
});

it("releases late preparation and denial without sending or keeping consent", async () => {
	const { page, plan, state } = await fixture();
	const late = Promise.withResolvers<PilotPlan>();
	state.prepare = () => late.promise;
	await press(page, "Private pilot");
	await page.screen.findByText(/No external read has started/);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
	late.resolve(plan);
	await waitFor(() => assert.deepEqual(state.revoked, [plan.id]));
	assert.deepEqual(state.checks, []);
	await review(page);
	await press(page, "Deny");
	await waitFor(() => assert.equal(state.revoked.length, 2));
	await press(page, "Private pilot");
	assert.ok(disabled(await page.screen.findByRole("button", { name: "Approve one external read" })));
	assert.deepEqual(state.approved, []);
});

it("aborts a cancelled read, ignores late counts and never repeats a spent approval", async () => {
	const { page, state, snapshot, plan } = await fixture();
	const late = Promise.withResolvers<Capture>();
	state.answer = () => late.promise;
	await page.user.click(await review(page));
	const checks = state.checks.length;
	const cancel = await page.screen.findByRole("button", { name: "Cancel read" });
	await page.user.keyboard("{Tab}");
	assert.ok(document.activeElement === cancel, "Cancel is the next keyboard action while reading");
	await page.user.keyboard("{Enter}");
	assert.ok(state.signal?.aborted);
	late.resolve(snapshot);
	await page.screen.findByText(/Cancelled.*No retry/);
	await page.loaded();
	assert.deepEqual(state.revoked, [plan.id]);
	assert.equal(state.checks.length, checks);
	assert.equal(state.approved.length, 1);
	assert.ok(!page.screen.queryByRole("table"));
	await press(page, "Close pilot");
	assert.ok(!page.screen.queryByRole("button", { name: "Private pilot" }));
});

it("clears a visible result as soon as the local grant check fails", async () => {
	const { page, state, plan } = await fixture();
	await page.user.click(await review(page));
	await page.screen.findByRole("table");
	state.current = false;
	await page.screen.findByText(/Pilot access could not be verified/, {}, { timeout: 2200 });
	assert.ok(!page.screen.queryByRole("table"));
	assert.ok(!page.screen.queryByText(plan.origin));
	assert.deepEqual(state.revoked, [plan.id]);
	assert.equal(state.approved.length, 1);
});

it("discards private counts when edit permission goes away", async () => {
	const { page, state, plan } = await fixture();
	await page.user.click(await review(page));
	await page.screen.findByRole("table");
	await page.setRole("participant");
	await waitFor(() => assert.deepEqual(state.revoked, [plan.id]));
	assert.ok(!page.screen.queryByRole("dialog"));
	assert.ok(!page.screen.queryByRole("button", { name: "Private pilot" }));
});

it("refuses expired plans before offering approval", async () => {
	const { page, plan, state } = await fixture();
	plan.expiresAt = Date.now() - 1;
	await press(page, "Private pilot");
	await page.screen.findByText(/The pilot expired/);
	assert.deepEqual(state.revoked, [plan.id]);
	assert.deepEqual(state.approved, []);
	assert.ok(!page.screen.queryByRole("checkbox"));
});

it("never shows a noncanonical destination with hidden URL fields", async () => {
	const { page, plan, state } = await fixture();
	plan.origin = "https://no-display@counts.invalid/?private-field";
	await press(page, "Private pilot");
	await page.screen.findByText(/No external read was started/);
	assert.ok(!page.screen.queryByText(/no-display|private-field/));
	assert.deepEqual(state.revoked, [plan.id]);
	assert.deepEqual(state.approved, []);
});

it("checks the spent grant before displaying a late response", async () => {
	const { page, state, plan, snapshot } = await fixture();
	state.answer = async () => {
		state.current = false;
		return snapshot;
	};
	await page.user.click(await review(page));
	await page.screen.findByText(/Pilot access could not be verified/);
	assert.ok(!page.screen.queryByRole("table"));
	assert.deepEqual(state.revoked, [plan.id]);
	assert.equal(state.approved.length, 1);
});

it("refuses a partial series instead of presenting it as the requested aggregate", async () => {
	const { page, snapshot } = await fixture();
	snapshot.frames.series[0]!.samples.pop();
	await page.user.click(await review(page));
	await page.screen.findByText(/No complete result/);
	assert.ok(!page.screen.queryByRole("table"));
});

it("does not display a failed read’s details or offer a retry", async () => {
	const { page, state } = await fixture();
	state.answer = async () => {
		throw new Error("test-only-no-display");
	};
	await page.user.click(await review(page));
	await page.screen.findByText(/No complete result.*No retry/);
	assert.ok(!page.screen.queryByText(/test-only-no-display/));
	assert.ok(!page.screen.queryByRole("button", { name: /approve|retry/i }));
	assert.equal(state.approved.length, 1);
});

it("keeps the full destination, consent and private table inside a German phone sheet", async () => {
	const { page, plan } = await fixture(true);
	await press(page, "Privater Pilotabruf");
	const sheet = await page.screen.findByRole("dialog", { name: "Privater Pilotabruf" });
	await within(sheet).findByText(plan.origin);
	assert.match(sheet.textContent!, /Tatsächliche Kosten unbekannt/);
	const fits = () => {
		for (const el of sheet.querySelectorAll("dd, table, button"))
			assert.ok(el.getBoundingClientRect().right <= 360, el.textContent!);
	};
	fits();
	await page.user.click(within(sheet).getByRole("checkbox", { name: "Externe Anfrage geprüft" }));
	await press(page, "Einmal extern abfragen");
	await within(sheet).findByRole("table", { name: /Ereignisse.*15 Ereigniszählungen/ });
	fits();
	await press(page, "Ergebnis verwerfen");
});
