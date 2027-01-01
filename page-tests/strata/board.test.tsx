// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { navigate } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import facet from "../../plugins/strata/web.tsx";

const facets = [{ name: "regolith.strata", facet }];
const find = (selector: string) =>
	waitFor(() => {
		const element = document.querySelector<HTMLElement>(selector);
		assert.ok(element, `waiting for ${selector}`);
		return element;
	});
const reads = (page: ComponentPage) => page.calls.log.filter(({ method }) => method === "capture").length;

async function open() {
	const page = await componentPage({ facets });
	page.show(await page.make(BoardKind, { name: "Checkout", input: {} }), BoardView);
	await find("[data-strata-plot]");
	return page;
}

it("inspects original buckets by keyboard, zooms locally and keeps review updates separate from capture reads", async () => {
	const page = await open();
	// This harness serves the bundle (and Wasm URL) on another origin. The full-app test exercises Blood;
	// selection and review must work in the same-origin loader's fallback too.
	const plot = await find("[data-strata-plot]");
	plot.focus();
	await page.user.keyboard("{Home}{Shift>}{ArrowRight}{/Shift}{Enter}");
	await waitFor(() =>
		assert.equal(document.querySelector<HTMLInputElement>("[data-strata-to]")?.value, "14:03:20.000"),
	);
	await page.user.click(await find("[data-strata-zoom]"));
	await find("[data-strata-reset]");
	assert.equal((await find("[data-strata-plot]")).getAttribute("aria-valuemax"), "1");
	await page.user.click(await find("[data-strata-mark]"));
	const editor = await find("[data-strata-comment]");
	await page.user.type(editor, "Why these buckets?");
	assert.equal(page.calls.log.filter(({ method }) => method === "comment").length, 0);
	await page.user.click(await find("[data-strata-post]"));
	await page.screen.findByText("Why these buckets?", { selector: "[data-strata-comment-id] p" });
	await page.user.type(await find("[data-strata-reply]"), "Before rollout.");
	await page.user.click(await find("[data-strata-send]"));
	await page.screen.findByText("Before rollout.", { selector: "[data-strata-comment-id] p" });
	await page.user.click(await find("[data-strata-resolve]"));
	await page.user.click(await page.screen.findByRole("button", { name: "Reopen" }));
	await find("[data-strata-reply]");
	await page.loaded();
	assert.equal(reads(page), 1, "review never reloads telemetry");
});

it("restores exact linked records and holds an old capture apart from a re-run", async () => {
	const page = await open();
	const id = (await find("[data-strata-capture]")).dataset["strataCapture"];
	await page.user.click(await page.screen.findByRole("button", { name: "Collapse POST /checkout" }));
	assert.ok(!document.querySelector('[data-strata-span="payment"]'));
	await page.user.click(await page.screen.findByRole("button", { name: "Expand POST /checkout" }));
	await page.user.click(await page.screen.findByRole("button", { name: "Open evidence 2" }));
	await find('[data-strata-span="payment"][aria-pressed="true"]');
	await page.user.click(await page.screen.findByRole("button", { name: "Collapse POST /checkout" }));
	assert.ok(!document.querySelector('[data-strata-span="payment"]'));
	assert.ok(document.querySelector('[data-strata-span="checkout"][aria-pressed="false"]'));
	await page.user.click(await page.screen.findByRole("button", { name: "Restore selection" }));
	await find('[data-strata-span="payment"][aria-pressed="true"]');
	assert.equal(document.querySelectorAll('[data-strata-log][aria-pressed="true"]').length, 2);
	assert.ok(document.querySelector('[data-strata-log="deploy"][aria-pressed="false"]'));
	await page.user.click(await find("[data-strata-rerun]"));
	await find('[data-strata-log="late"]');
	assert.notEqual((await find("[data-strata-capture]")).dataset["strataCapture"], id);
	await page.user.click(await find("[data-strata-previous]"));
	await find(`[data-strata-capture="${id}"]`);
	assert.ok(!document.querySelector('[data-strata-log="late"]'));
});

it("keeps private drafts per anchor, cites a second mark and links to one exact reply", async () => {
	const page = await open();
	const marker = () => page.screen.findByRole("button", { name: "Open evidence 1" });
	await page.user.click(await marker());
	await page.user.type(await find("[data-strata-comment]"), "Private until posted");
	await page.user.click(await page.screen.findByRole("button", { name: "Close review" }));
	await page.user.click(await page.screen.findByRole("button", { name: "Open evidence 2" }));
	assert.equal(((await find("[data-strata-comment]")) as HTMLTextAreaElement).value, "");
	await page.user.click(await marker());
	await page.screen.findByDisplayValue("Private until posted");
	assert.equal(page.calls.log.filter(({ method }) => method === "comment" || method === "ask").length, 0);
	await page.user.click(await find("[data-strata-post]"));
	await page.user.type(await find("[data-strata-reply]"), "See the span.");
	await page.user.click(await find("[data-strata-thread] summary"));
	await page.user.click(await page.screen.findByRole("checkbox", { name: "Evidence 2" }));
	await page.user.click(await find("[data-strata-send]"));
	const comment = (
		await page.screen.findByText("See the span.", { selector: "[data-strata-comment-id] p" })
	).closest<HTMLElement>("[data-strata-comment-id]");
	assert.ok(comment);
	assert.match(comment.textContent ?? "", /Evidence 2/);
	const href = comment.querySelector<HTMLElement>("[data-strata-link]")?.dataset["strataLink"];
	assert.ok(href);
	const url = new URL(href);
	assert.ok(url.pathname.endsWith(`/reply/${comment.dataset["strataCommentId"]}`));
	assert.ok(!url.href.includes("Private"));
	assert.equal(page.calls.log.filter(({ method }) => method === "ask").length, 0);
	navigate(url.pathname + location.search);
	const target = await find("[data-strata-comment-id][data-strata-target]");
	assert.equal(target.dataset["strataCommentId"], comment.dataset["strataCommentId"]);
	await waitFor(() => assert.ok(document.activeElement === target, "reply must receive focus"));
	navigate(`${url.pathname.slice(0, url.pathname.lastIndexOf("/"))}/missing${location.search}`);
	await find("[data-strata-unavailable]");
	assert.ok(!document.querySelector("[data-strata-review]"));
});

it("marks precise typed times with an explicit note from the phone evidence sheet", async () => {
	const page = await componentPage({ facets, viewport: { width: 360, height: 720, phone: true } });
	page.show(await page.make(BoardKind, { name: "Checkout", input: {} }), BoardView);
	const start = await find("[data-strata-from]");
	await page.user.clear(start);
	await page.user.type(start, "14:05:03.151");
	await page.user.click(await find("[data-strata-times]"));
	await page.user.click(await find("[data-strata-tray-toggle]"));
	const field = await page.screen.findByLabelText("Optional note");
	await page.user.type(field, "  After first retry  ");
	assert.ok(!page.calls.log.some(({ method }) => method === "mark"));
	await page.user.click(await find("[data-strata-save-note]"));
	const review = await find("[data-strata-review]");
	assert.match(review.textContent ?? "", /14:05:03\.151/);
	assert.match(review.textContent ?? "", /After first retry/);
	assert.ok(!document.querySelector("[data-strata-note]"));
	assert.equal(page.calls.log.filter(({ method }) => method === "mark").length, 1);
	const board = await find("[data-strata-capture]");
	assert.ok(board.scrollWidth <= board.clientWidth, "board must fit a phone pane");
});

it("filters events without losing the selection and removes discussion controls on a role change", async () => {
	const page = await open();
	await page.user.click(await find('[data-strata-span="payment"]'));
	const filter = await page.screen.findByPlaceholderText("Filter events by text, ID, service or severity");
	await page.user.type(filter, "retry-2");
	assert.equal(document.querySelectorAll("[data-strata-log]").length, 1);
	await page.user.click(await find('[data-strata-log="retry-2"]'));
	assert.ok(document.querySelector('[data-strata-span="payment"][aria-pressed="true"]'));
	await page.user.click(await find("[data-strata-mark]"));
	await find("[data-strata-comment]");
	await find('[data-strata-log="deploy"]');
	await page.setRole("viewer");
	await page.screen.findByText(/Read only/);
	assert.ok(
		!document.querySelector("[data-strata-mark], [data-strata-comment], [data-strata-post], [data-strata-ask]"),
	);
	assert.ok(document.querySelector('[data-strata-log="retry-2"][aria-pressed="true"]'));
	assert.ok(document.querySelector('[data-strata-span="payment"][aria-pressed="true"]'));
});

it("does not substitute the latest snapshot for an invalid or missing evidence link", async () => {
	const page = await open();
	const { pathname, search } = location;
	const start = pathname.split("/-/")[0];
	for (const piece of ["capture/missing", "capture/bad/anchor"]) {
		navigate(`${start}/-/${piece}${search}`);
		await find("[data-strata-unavailable]");
		await page.loaded();
		assert.ok(!document.querySelector("[data-strata-plot]"));
	}
});
