// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor, within } from "@testing-library/dom";
import { BoardKind, BoardView, type OncePlan } from "../../plugins/strata/contract.ts";
import type { Capture } from "../../plugins/strata/model.ts";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import facet from "../../plugins/strata/web.tsx";

const facets = [{ name: strataPlugin.name, facet }];
const calls = (page: ComponentPage, method: string) => page.calls.log.filter((call) => call.method === method);
const press = async (page: ComponentPage, name: string) =>
	page.user.click(await page.screen.findByRole("button", { name }));
const disabled = (button: Element) =>
	button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true";
async function open() {
	const page = await componentPage({ facets });
	page.show(await page.make(BoardKind, { name: "Demo", input: {} }), BoardView);
	await page.screen.findByRole("button", { name: "Boards" });
	await page.loaded();
	assert.ok(page.screen.queryByRole("button", { name: "Preview once" }), "editor access to Preview once");
	return page;
}
async function review(page: ComponentPage) {
	await press(page, "Preview once");
	const read = await page.screen.findByRole("button", { name: "Approve one read" });
	assert.ok(disabled(read));
	await page.user.click(await page.screen.findByRole("checkbox", { name: "I checked the request" }));
	return read;
}

it("prepares only on request, then requires independent approvals of one fixed read and the exact shared capture", async () => {
	const page = await open();
	const address = location.href;
	assert.equal(calls(page, "prepareOnce").length, 0);
	assert.equal(calls(page, "approveOnce").length, 0);
	const approve = await review(page);
	const sheet = await page.screen.findByRole("dialog", { name: "Preview once" });
	assert.match(sheet.textContent!, /Only you.*Nothing is saved/);
	assert.match(sheet.textContent!, /local\.v1.*event-count\.v1.*sample.*all/);
	assert.match(sheet.textContent!, /1 local attempt.*0 external calls.*2 seconds.*1024 response bytes/);
	const times = Array.from(sheet.querySelectorAll("time"), (node) => Date.parse(node.dateTime));
	assert.equal(times.length, 3);
	assert.equal(times[1]! - times[0]!, 15 * 60_000);
	assert.equal(calls(page, "prepareOnce").length, 1);
	assert.equal(calls(page, "approveOnce").length, 0);
	const held = page.calls.holdAnswer(BoardKind, "approveOnce");
	await page.user.click(approve);
	const { snapshot, confirmation } = (await held.answered) as { snapshot: Capture; confirmation: string };
	held.release();
	const { plan } = calls(page, "approveOnce")[0]!.args[0] as { plan: OncePlan };
	assert.deepEqual([plan.window.from, plan.window.to, plan.expiresAt], times);
	await page.screen.findByText("Private result · not shared");
	assert.ok(!page.screen.queryByRole("button", { name: "Save shared evidence" }));
	assert.equal(location.href, address);
	const checkTable = () => {
		const table = within(sheet).getByRole("table");
		const rows = Array.from(table.querySelectorAll("tbody tr"));
		assert.equal(rows.length, 15);
		for (const row of rows) {
			const time = row.querySelector("time")!;
			assert.equal(time.textContent, time.dateTime.slice(0, 16).replace("T", " "));
		}
		assert.deepEqual(
			rows.map((row) => ({
				at: Date.parse(row.querySelector("time")!.dateTime),
				value: Number(row.querySelector("td")!.textContent),
			})),
			snapshot.frames.series[0]!.samples,
		);
	};
	checkTable();
	await press(page, "Review sharing");
	assert.match(sheet.textContent!, /All current and future board readers.*agents/);
	assert.match(sheet.textContent!, /Team › Demo/);
	assert.match(sheet.textContent!, /seven days after capture unless pinned/);
	assert.ok(!sheet.textContent!.includes(confirmation));
	checkTable();
	const save = () => within(sheet).getByRole("button", { name: "Save shared evidence" });
	const confirm = () => page.user.click(within(sheet).getByRole("checkbox", { name: "I checked sharing" }));
	assert.ok(disabled(save()));
	await confirm();
	await press(page, "Keep private");
	await press(page, "Review sharing");
	assert.ok(disabled(save()));
	await confirm();
	assert.equal(calls(page, "shareOnce").length, 0);
	await page.user.click(save());
	await waitFor(() =>
		assert.ok(
			document.querySelector("[data-strata-capture]")?.textContent?.includes(snapshot.frames.version),
			"the new frozen capture",
		),
	);
	await page.loaded();
	assert.equal(calls(page, "shareOnce").length, 1);
	assert.deepEqual(calls(page, "shareOnce")[0]!.args[0], { id: plan.id, confirmation });
	assert.equal(calls(page, "approveOnce").length, 1);
	assert.equal(calls(page, "prepareOnce").length, 1);
	assert.ok(!document.querySelector("[data-strata-rerun], [data-strata-compare]"));
	assert.ok(!page.calls.log.some(({ method }) => ["freeze", "rerun", "poll", "ask", "submit"].includes(method)));
});

it("revokes on denial and cancellation, ignores late data and never restores a decision on reopen", async () => {
	const page = await open();
	await review(page);
	await press(page, "Deny");
	await waitFor(() => assert.equal(calls(page, "revokeOnce").length, 1));
	assert.equal(calls(page, "approveOnce").length, 0);
	const read = await review(page);
	const late = page.calls.holdAnswer(BoardKind, "approveOnce");
	await page.user.click(read);
	await late.answered;
	await press(page, "Cancel read");
	late.release();
	await page.screen.findByText(/Cancelled. No result was shared/);
	await press(page, "Close preview");
	await press(page, "Preview once");
	assert.ok(disabled(await page.screen.findByRole("button", { name: "Approve one read" })));
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.equal(calls(page, "revokeOnce").length, 3));
	await page.loaded();
	assert.equal(calls(page, "prepareOnce").length, 3);
	assert.equal(calls(page, "approveOnce").length, 1);
	assert.equal(calls(page, "shareOnce").length, 0);
	assert.ok(!page.screen.queryByText("Private result · not shared"));
});

it("releases a late preparation without opening or running it", async () => {
	const page = await open();
	const late = page.calls.holdAnswer(BoardKind, "prepareOnce");
	await press(page, "Preview once");
	const plan = (await late.answered) as OncePlan;
	await page.screen.findByText(/Preparing the request/);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
	late.release();
	await page.loaded();
	assert.deepEqual(
		calls(page, "revokeOnce").map((call) => call.args[0]),
		[{ id: plan.id }],
	);
	assert.ok(!page.screen.queryByRole("dialog"));
	assert.equal(calls(page, "approveOnce").length, 0);
});

it("leaves a failed read private without a retry or a reuse of its approval", async () => {
	const page = await open();
	const read = await review(page);
	page.calls.refuse(BoardKind, "approveOnce", new Error("Read failed"));
	await page.user.click(read);
	await page.screen.findByText(/No result was shared. Start a new preview/);
	await page.loaded();
	assert.ok(!page.screen.queryByRole("button", { name: "Approve one read" }));
	assert.ok(!page.screen.queryByRole("button", { name: "Review sharing" }));
	assert.equal(calls(page, "approveOnce").length, 1);
	assert.equal(calls(page, "shareOnce").length, 0);
});

it("drops the private result and both actions on loss of edit permission", async () => {
	const page = await open();
	await page.user.click(await review(page));
	await press(page, "Review sharing");
	await page.setRole("participant");
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
	await page.loaded();
	assert.ok(!page.screen.queryByRole("button", { name: "Preview once" }));
	assert.ok(!page.screen.queryByRole("button", { name: "Save shared evidence" }));
	assert.equal(calls(page, "shareOnce").length, 0);
});

it("fits a German phone review and does not retry an unconfirmed save", async () => {
	const page = await componentPage({ facets, language: "de", viewport: { width: 360, height: 720, phone: true } });
	page.show(await page.make(BoardKind, { name: "W".repeat(120), input: {} }), BoardView);
	await press(page, "Einmalige Vorschau");
	await page.user.click(await page.screen.findByRole("checkbox", { name: "Anfrage geprüft" }));
	await press(page, "Einmaliges Lesen erlauben");
	await press(page, "Freigabe prüfen");
	const sheet = await page.screen.findByRole("dialog", { name: "Einmalige Vorschau" });
	for (const el of sheet.querySelectorAll("dd, table, button"))
		assert.ok(el.getBoundingClientRect().right <= 360, el.textContent!);
	await page.user.click(await page.screen.findByRole("checkbox", { name: "Freigabe geprüft" }));
	const save = page.calls.holdAnswer(BoardKind, "shareOnce");
	await press(page, "Beleg für alle speichern");
	await save.answered;
	save.refuse(new Error("Offline"));
	await page.screen.findByText(/Speichern nicht bestätigt/);
	await page.loaded();
	assert.ok(!page.screen.queryByRole("button", { name: "Beleg für alle speichern" }));
	assert.equal(calls(page, "shareOnce").length, 1);
	assert.equal(calls(page, "approveOnce").length, 1);
});
