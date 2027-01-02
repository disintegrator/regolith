// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { within, waitFor } from "@testing-library/dom";
import { simulateLayout } from "../../plugins/strata/dashboard-simulation.ts";
import { DashboardLoading, DashboardPanels } from "../../plugins/strata/dashboard-panels.tsx";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import type { DashboardRecipe } from "../../plugins/strata/source/dashboard-recipe.ts";
import facet from "../../plugins/strata/web.tsx";

const recipe: DashboardRecipe = {
	version: 1,
	title: "Layout",
	minutes: 30,
	refresh: 60,
	filters: [],
	panels: (["ms", "per-second"] as const).map((unit) => ({
		id: unit,
		title: `Panel ${unit}`,
		source: "example",
		group: "Group",
		display: "line",
		aggregation: "avg",
		unit,
		query: {
			kind: "json",
			args: '{"from":"${from}","to":"${to}"}',
			rows: "rows",
			time: "at",
			value: "value",
			timestamp: "ms",
		},
	})),
};
const window = { from: epochOf(0), to: epochOf(1800000) };
for (const phone of [true, false])
	it(`reserves ${phone ? "a narrow stack" : "two columns"} without inventing samples or reading before permission`, async () => {
		const page = await componentPage({
			facets: [{ name: strataPlugin.name, facet }],
			language: phone ? "de" : "en",
			viewport: { width: phone ? 320 : 1440, height: 800, phone },
		});
		page.render(<DashboardLoading recipe={recipe} window={window} busy={false} />);
		const group = await page.screen.findByRole("group", { name: "Group" });
		await page.loaded();
		const panels = group.querySelectorAll<HTMLElement>("[data-strata-waiting]");
		assert.equal(panels.length, 2);
		assert.equal(panels[0].getBoundingClientRect().top === panels[1].getBoundingClientRect().top, !phone);
		for (const panel of panels) {
			assert.ok(panel.scrollWidth <= panel.clientWidth);
			assert.equal(panel.getAttribute("aria-busy"), "false");
			assert.match(panel.textContent!, phone ? /Warten auf Daten/ : /Waiting for data/);
			assert.match(panel.textContent!, /00:00UTC00:30/);
		}
		assert.match(panels[1].textContent!, /\/s/);
		page.render(<DashboardLoading recipe={recipe} window={window} busy />);
		await page.loaded();
		assert.equal(group.querySelectorAll('[aria-busy="true"]').length, 2);
		assert.ok(!group.querySelector("[data-strata-plot],[data-strata-series],button,input"));
		assert.ok(!page.calls.log.some((c) => /dashboard|mcp|poll/i.test(c.method)));
	});

it("keeps the cursor and keyboard live while the per-panel investigation controls are collapsed", async () => {
	const page = await componentPage({
		facets: [{ name: strataPlugin.name, facet }],
		viewport: { width: 320, height: 750, phone: true },
	});
	const result = simulateLayout(recipe, ["A", "B"]);
	let held = false;
	page.render(
		<DashboardPanels
			chartsFirst
			recipe={recipe}
			result={result}
			hold={() => {
				held = true;
			}}
		/>,
	);
	const panel = await page.screen.findByRole("region", { name: "Panel ms" });
	const toggle = within(panel).getByRole("button", { name: "Inspect Panel ms" });
	assert.equal(toggle.getAttribute("aria-expanded"), "false");
	assert.ok(!panel.querySelector("[data-strata-choose],[data-strata-zoom],form"));
	assert.ok(panel.querySelector("[data-strata-readout]"));
	assert.ok(panel.scrollWidth <= panel.clientWidth);
	assert.equal(held, false);
	const slider = within(panel).getByRole("slider");
	slider.focus();
	await page.user.keyboard("{Home}{ArrowRight}{Enter}");
	await waitFor(() => assert.ok(panel.querySelector("[data-strata-zoom]"), "selection exposes zoom"));
	const zoom = within(panel).getByRole("button", { name: "Zoom in" });
	assert.ok(zoom.hasAttribute("data-icon-button"));
	assert.ok(zoom.getBoundingClientRect().bottom <= slider.getBoundingClientRect().top);
	assert.equal(held, true);
	assert.equal(page.screen.getAllByRole("slider")[1].ariaValueNow, "1");
	await page.user.click(toggle);
	await waitFor(() => assert.equal(toggle.getAttribute("aria-expanded"), "true"));
	assert.equal(document.querySelectorAll("[data-strata-times]").length, 1);
	assert.ok(panel.querySelector("[data-strata-choose]"));
	await page.user.click(toggle);
	await waitFor(() => assert.ok(!panel.querySelector("form"), "time editor folded"));
	assert.equal(slider.ariaValueNow, "1");
});
