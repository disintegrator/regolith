// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { demo } from "../../plugins/strata/checkout.ts";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import facet from "../../plugins/strata/web.tsx";

const find = (selector: string) =>
	waitFor(() => {
		const node = document.querySelector<HTMLElement>(selector);
		assert.ok(node, selector);
		return node;
	});

it("freezes compact streams with the selected label and reopens the original offset clock and exact values", async () => {
	const page = await componentPage({ facets: [{ name: "regolith.strata", facet }] });
	const { definition } = demo();
	definition.binding = { source: "synthetic", template: "signals.v1", streams: 2 };
	definition.links = [];
	definition.panels = ["current", "previous"].map((id) => ({
		kind: "plot",
		id,
		title: `Plot ${id}`,
		input: "series",
		series: id === "previous" ? ["current", "previous"] : [id],
	}));
	page.show(await page.make(BoardKind, { name: "Aligned streams", input: { template: definition } }), BoardView);
	await find("[data-strata-preview] [data-strata-plot]");
	await page.user.click(await find('[data-strata-series="previous"]'));
	await find('[data-strata-series="previous"][aria-pressed="true"]');
	const sliders = page.screen.getAllByRole("slider");
	assert.equal(sliders.length, 2);
	sliders[1].focus();
	await page.user.keyboard("{Home}{ArrowRight}{Enter}");
	await find('[data-strata-mode="paused"]');
	const readouts = sliders.map((slider) => slider.ariaValueText ?? "");
	const current = readouts[0].split(" · ");
	const previous = readouts[1].split(" · ");
	assert.equal(current[0], "Current");
	assert.equal(previous[0], "Previous hour");
	assert.equal(
		(Date.parse(`2000-01-01T${current[1]}Z`) - Date.parse(`2000-01-01T${previous[1]}Z`) + 86_400_000) % 86_400_000,
		3_600_000,
	);
	assert.equal(sliders[0].ariaValueNow, sliders[1].ariaValueNow);
	await page.user.click(await find("[data-strata-freeze]"));
	const confirm = await find("[data-strata-confirm]");
	await page.screen.findByText(/signals-.* · 2 series ·/);
	await page.user.click(confirm);
	const review = await find("[data-strata-review]");
	assert.match(review.textContent ?? "", /Previous hour/);
	await page.user.click(await page.screen.findByRole("button", { name: "Close review" }));
	await page.user.click(await find('[data-strata-panel="previous"] [data-strata-series="current"]'));
	await find('[data-strata-series="previous"][aria-pressed="false"]');
	await page.user.click(await page.screen.findByRole("button", { name: "Open evidence 1" }));
	await find("[data-strata-review]");
	await find('[data-strata-series="previous"][aria-pressed="true"]');
	const selected = page.screen.getAllByRole("slider")[1];
	assert.equal(selected.ariaValueText?.split("; ")[1], readouts[1]);
	await page.user.click(await page.screen.findByRole("button", { name: /Exact values.*Previous hour/ }));
	const rows = await page.screen.findAllByRole("row");
	assert.ok(rows[2].textContent?.includes(previous[1]));
	assert.equal(rows[2].lastElementChild?.textContent, previous[2].split(" ")[0]);
});
