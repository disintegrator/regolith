// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { DashboardSample } from "../../plugins/strata/dashboard-sample.tsx";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import { type DashboardRecipe, validRecipe } from "../../plugins/strata/source/dashboard-recipe.ts";
import facet from "../../plugins/strata/web.tsx";

it("marks every sample panel as simulated and keeps inspection local when the draft changes", async () => {
	const page = await componentPage({
		facets: [{ name: strataPlugin.name, facet }],
		language: "de",
		viewport: { width: 360, height: 720, phone: true },
	});
	const recipe: DashboardRecipe = {
		version: 1,
		title: "Layout",
		minutes: 30,
		refresh: 60,
		filters: [{ name: "shade", label: "Shade", value: "hidden_filter" }],
		panels: (["line", "points", "value"] as const).map((display) => ({
			id: display,
			title: display,
			source: "example",
			group: "Group",
			display,
			aggregation: "avg",
			unit: "%",
			query: {
				kind: "json",
				args: '{"from":"${from}","to":"${to}","key":"hidden_args"}',
				rows: "rows",
				time: "at",
				value: "value",
				timestamp: "ms",
			},
		})),
	};
	assert.ok(validRecipe(recipe));
	page.render(<DashboardSample recipe={recipe} />);
	const sample = await page.screen.findByRole("region", { name: "Simuliertes Layout" });
	await page.loaded();
	assert.match(sample.textContent!, /führt keine Abfragen aus/);
	assert.doesNotMatch(sample.textContent!, /hidden_filter|hidden_args/);
	assert.equal(sample.querySelectorAll("[data-strata-group]").length, 1);
	assert.equal(sample.querySelectorAll("[data-strata-panel]").length, 3);
	assert.equal(sample.querySelectorAll("[data-strata-series]").length, 5);
	for (const legend of sample.querySelectorAll("[data-strata-series]"))
		assert.match(legend.textContent!, /^Simulation [AB]$/);
	assert.ok(!sample.querySelector("[data-strata-evidence],[data-strata-freeze],[data-strata-link]"));
	const plot = sample.querySelector<HTMLElement>("[data-strata-plot]")!;
	plot.focus();
	await page.user.keyboard("{Home}{Enter}");
	await waitFor(() => assert.ok(sample.querySelector("[data-strata-selection]"), "sample selection"));
	await page.user.click(sample.querySelector<HTMLElement>('[data-strata-focus="line"]')!);
	await waitFor(() => assert.equal(sample.querySelectorAll("[data-strata-panel]").length, 1));
	page.render(<DashboardSample recipe={{ ...recipe, minutes: 15, panels: recipe.panels.slice(1) }} />);
	await waitFor(() => assert.equal(sample.querySelectorAll("[data-strata-panel]").length, 2));
	await page.loaded();
	assert.ok(!sample.querySelector("[data-strata-selection]"));
	assert.deepEqual(
		page.calls.log.map((c) => c.method).filter((name) => /dashboard|mcp|freeze|poll/i.test(name)),
		[],
	);
});
