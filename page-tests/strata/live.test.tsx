// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { navigate } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { demo } from "../../plugins/strata/checkout.ts";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import { follow } from "../../plugins/strata/follow.ts";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import facet from "../../plugins/strata/web.tsx";

const facets = [{ name: strataPlugin.name, facet }];
const find = (selector: string) =>
	waitFor(() => {
		const node = document.querySelector<HTMLElement>(selector);
		assert.ok(node, `waiting for ${selector}`);
		return node;
	});
const calls = (page: ComponentPage, method: string) => page.calls.log.filter((call) => call.method === method).length;
async function open(template = false) {
	const page = await componentPage({ facets });
	const id = await page.make(BoardKind, { name: "Checkout", input: template ? { template: demo().definition } : {} });
	page.show(id, BoardView);
	await find("[data-strata-plot]");
	return page;
}

it("keeps a moving preview local, pauses on selection and confirms the audience before freezing the exact version", async () => {
	const page = await open(true);
	const preview = (await find("[data-strata-preview]")).dataset.strataPreview;
	assert.ok(preview);
	assert.equal(calls(page, "poll"), 1);
	assert.equal(calls(page, "capture"), 0);
	const plot = await find("[data-strata-plot]");
	await page.user.hover(plot);
	await find('[data-strata-mode="live"]');
	plot.focus();
	await page.user.keyboard("{Home}{Enter}");
	await find('[data-strata-mode="paused"]');
	await page.user.click(await find("[data-strata-freeze]"));
	const confirm = await find("[data-strata-confirm]");
	assert.match(document.body.textContent!, /All board readers/);
	assert.equal(calls(page, "freeze"), 0);
	await page.user.click(confirm);
	await find(`[data-strata-capture="${preview}"] [data-strata-review]`);
	await page.loaded();
	assert.equal(calls(page, "freeze"), 1);
	assert.equal(calls(page, "poll"), 1);
	assert.equal(calls(page, "capture"), 1);
	assert.ok(!document.querySelector("[data-strata-feed]"));
});

it("runs only the explicit historical query and returns to the unchanged original, never the latest fallback", async () => {
	const page = await open();
	const id = (await find("[data-strata-capture]")).dataset.strataCapture;
	assert.equal(calls(page, "poll"), 0);
	await page.user.click(await find("[data-strata-compare]"));
	await find("[data-strata-comparison]");
	await find('[data-strata-log="late"]');
	assert.equal(calls(page, "poll"), 1);
	assert.equal(calls(page, "freeze"), 0);
	await page.user.click(await find("[data-strata-original]"));
	await find(`[data-strata-capture="${id}"]`);
	assert.ok(!document.querySelector('[data-strata-log="late"]'));
	navigate(`${location.pathname.split("/-/")[0]}/-/window/missing${location.search}`);
	await find("[data-strata-unavailable]");
	assert.equal(calls(page, "poll"), 1);
});

it("applies filters locally, fetches once on resume and never saves them to the board or the URL", async () => {
	const page = await open();
	await page.user.click(await find("[data-strata-live]"));
	await find("[data-strata-preview]");
	await page.user.click(await find("[data-strata-filters]"));
	await page.user.type(await find('[data-strata-field="region"]'), "-secondary");
	assert.equal(calls(page, "poll"), 1);
	await page.user.click(await find("[data-strata-apply]"));
	await page.screen.findByText(/eu-west-secondary/);
	assert.equal(calls(page, "poll"), 2);
	assert.ok(!location.href.includes("secondary"));
	await page.user.click(await find("[data-strata-hold]"));
	await find('[data-strata-mode="paused"]');
	await page.user.click(await find("[data-strata-hold]"));
	await waitFor(() => assert.equal(calls(page, "poll"), 3));
	await page.loaded();
	assert.equal(calls(page, "revise"), 0);
	assert.equal(calls(page, "freeze"), 0);
	await page.setRole("viewer");
	await waitFor(() => assert.ok(!document.querySelector("[data-strata-freeze]")));
});

it("cancels an in-flight read when the view leaves the viewport, catches up once and stops on disposal", async () => {
	const page = await open();
	const surface = await find("[data-strata-capture]");
	const requests: AbortSignal[] = [];
	const dispose = follow(
		surface,
		10000,
		(signal) =>
			new Promise<void>((resolve) => {
				requests.push(signal);
				signal.addEventListener("abort", () => resolve(), { once: true });
			}),
	);
	try {
		await waitFor(() => assert.equal(requests.length, 1));
		surface.hidden = true;
		surface.style.display = "none";
		await waitFor(() => assert.equal(requests[0].aborted, true));
		surface.hidden = false;
		surface.style.removeProperty("display");
		await waitFor(() => assert.equal(requests.length, 2));
		assert.ok(!requests[1].aborted);
		assert.equal(calls(page, "poll"), 0);
	} finally {
		dispose();
	}
	assert.equal(requests[1].aborted, true);
});

it("abandons a half-selected interval on resume and never offers a default-window rerun for a locally filtered freeze", async () => {
	const page = await open(true);
	await page.user.click(await find("[data-strata-choose]"));
	await page.user.keyboard("{Home}{Enter}");
	await find('[data-strata-mode="paused"]');
	await find('[data-strata-choose][aria-pressed="true"]');
	await page.user.click(await find("[data-strata-hold]"));
	await find('[data-strata-mode="live"]');
	await find('[data-strata-choose][aria-pressed="false"]');
	await page.user.click(await find("[data-strata-filters]"));
	await page.user.type(await find('[data-strata-field="region"]'), "-east");
	await page.user.click(await find("[data-strata-apply]"));
	await page.screen.findByText(/eu-west-east/);
	await page.user.click(await find("[data-strata-freeze]"));
	await page.user.click(await find("[data-strata-confirm]"));
	await find("[data-strata-capture]");
	assert.ok(!document.querySelector("[data-strata-rerun]"));
	await page.user.click(await find("[data-strata-compare]"));
	await find("[data-strata-comparison]");
	await page.screen.findByText(/eu-west-east/);
	assert.equal(calls(page, "rerun"), 0);
});

it("restores the same mark without hiding the selected records behind a stale local search", async () => {
	const page = await open();
	const marker = await page.screen.findByRole("button", { name: "Open evidence 2" });
	await page.user.click(marker);
	await find('[data-strata-log="retry-1"][aria-pressed="true"]');
	const search = await page.screen.findByPlaceholderText("Filter events by text, ID, service or severity");
	await page.user.type(search, "deploy");
	await waitFor(() => assert.ok(!document.querySelector('[data-strata-log="retry-1"]')));
	await page.user.click(await page.screen.findByRole("button", { name: "Restore selection" }));
	await find('[data-strata-log="retry-1"][aria-pressed="true"]');
	assert.equal(document.querySelectorAll('[data-strata-log][aria-pressed="true"]').length, 2);
	await page.user.click(await page.screen.findByRole("button", { name: "Close review" }));
	await waitFor(() => assert.equal(document.activeElement, marker));
});

it("gives failed reads and long titles room on a phone; retry starts one fresh read", async () => {
	const page = await componentPage({ facets, viewport: { width: 360, height: 720, phone: true } });
	const template = demo().definition;
	template.panels[0].title = "W".repeat(120);
	const board = await page.make(BoardKind, { name: "Wide titles", input: { template } });
	page.calls.refuse(BoardKind.contract, "poll", new Error("Offline test"));
	page.show(board, BoardView);
	const retry = await find("[data-strata-refresh]");
	const surface = await find("[data-strata-loading]");
	assert.ok(surface.clientWidth >= 250, `loading surface: ${surface.clientWidth}px`);
	assert.equal(calls(page, "poll"), 1);
	await page.user.click(retry);
	await find("[data-strata-preview]");
	const control = await page.screen.findByRole("button", { name: `Focus ${template.panels[0].title}` });
	assert.ok(control.getBoundingClientRect().right <= 360);
	assert.equal(calls(page, "poll"), 2);
});

it("describes linked records separately from direct selections and pauses on local intent", async () => {
	const page = await open();
	await page.user.click(await page.screen.findByRole("button", { name: "Open evidence 1" }));
	await find('[data-strata-span="payment"][aria-description][aria-pressed="false"]');
	await find('[data-strata-log="retry-1"][aria-description][aria-pressed="false"]');
	assert.ok(!document.querySelector('[data-strata-log="deploy"][aria-description]'));
});

it("lists earlier discussions on demand from live and opens the exact frozen thread without a requery", async () => {
	const page = await open();
	const original = (await find("[data-strata-capture]")).dataset.strataCapture!;
	await page.user.click(await page.screen.findByRole("button", { name: "Open evidence 2" }));
	await page.user.type(await find("[data-strata-comment]"), "Why the second retry?");
	await page.user.click(await find("[data-strata-post]"));
	const thread = (await find("[data-strata-thread]")).dataset.strataThread!;
	await page.user.click(await find("[data-strata-resolve]"));
	await page.screen.findByRole("button", { name: "Reopen" });
	await page.user.click(await find("[data-strata-live]"));
	await find("[data-strata-preview]");
	const prior = calls(page, "review");
	await page.user.click(await find("[data-strata-history]"));
	const expand = await find(`[data-strata-history-expand="${original}"]`);
	assert.equal(calls(page, "review"), prior);
	await page.user.click(expand);
	const list = await find("[data-strata-history-review]");
	assert.match(list.textContent ?? "", /Resolved.*1 post/);
	assert.match(list.textContent ?? "", /Why the second retry/);
	assert.equal(calls(page, "review"), prior + 1);
	assert.equal(calls(page, "capture"), 1);
	await page.user.click(await find(`[data-strata-history-thread="${thread}"]`));
	await find(`[data-strata-capture="${original}"] [data-strata-thread="${thread}"][data-strata-target]`);
	assert.equal(calls(page, "poll"), 1);
	assert.equal(calls(page, "capture"), 2);
});

it("keeps the last result only on transient failure and clears it on loss of access", async () => {
	const page = await open(true);
	const preview = await find("[data-strata-preview]");
	const version = preview.dataset.strataPreview;
	await page.user.click(await find("[data-strata-hold]"));
	await find('[data-strata-mode="paused"]');
	page.calls.refuse(BoardKind, "poll", new Error("Local failure"));
	await page.user.click(await find("[data-strata-hold]"));
	await page.screen.findByText("Refresh failed. Showing the last successful result.");
	assert.equal((await find("[data-strata-preview]")).dataset.strataPreview, version);
	assert.ok(preview.isConnected);
	assert.equal(calls(page, "poll"), 2);
	const late = page.calls.holdAnswer(BoardKind, "poll");
	await page.user.click(await find("[data-strata-refresh]"));
	await late.answered;
	await page.setRole("none");
	await waitFor(() => assert.equal(preview.isConnected, false));
	late.release();
	await page.loaded();
	assert.ok(!document.querySelector("[data-strata-preview], [data-strata-plot], [data-strata-freeze]"));
	assert.equal(calls(page, "poll"), 3);
});
