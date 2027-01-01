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
