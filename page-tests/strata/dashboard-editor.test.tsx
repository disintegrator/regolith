// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { fireEvent } from "@testing-library/dom";
import { useState } from "react";
import { DashboardEditor, emptyRecipe } from "../../plugins/strata/dashboard-editor.tsx";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import type { DashboardRecipe } from "../../plugins/strata/source/dashboard-recipe.ts";
import facet from "../../plugins/strata/web.tsx";

it("keeps each panel’s alias and arguments through reorder and a rejected import on a phone", async () => {
	const page = await componentPage({
		facets: [{ name: strataPlugin.name, facet }],
		viewport: { width: 360, height: 720, phone: true },
	});
	const stages: boolean[] = [];
	function Editor() {
		const [recipe, setRecipe] = useState(emptyRecipe);
		return <DashboardEditor recipe={recipe} onChange={setRecipe} onStaging={(pending) => stages.push(pending)} />;
	}
	page.render(<Editor />);
	const press = async (name: string) => page.user.click(await page.screen.findByRole("button", { name }));
	const fill = async (name: string, value: string) =>
		fireEvent.input(await page.screen.findByRole("textbox", { name }), { target: { value } });
	await fill("Dashboard title", "Weather");
	await fill("Panel title", "Morning");
	await press("Add panel");
	await fill("Panel title", "Evening");
	await press("New alias");
	await fill("New source alias", "west");
	await press("Use alias");
	const args = JSON.stringify({ start: "${from}", end: "${to}" });
	await fill("Arguments (JSON)", args);
	await press("Move up");
	assert.ok(page.screen.getByDisplayValue("Evening"));
	await press("Import JSON");
	await fill("Dashboard JSON", '{"widgets":[]}');
	await press("Check import");
	await page.screen.findByRole("alert");
	assert.equal(page.screen.queryByRole("button", { name: "Replace draft" }), null);
	await press("Cancel");
	await press("Export recipe");
	const output = await page.screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Portable JSON" });
	const result: DashboardRecipe = JSON.parse(output.value);
	assert.deepEqual(
		result.panels.map((p) => [p.title, p.source]),
		[
			["Evening", "west"],
			["Morning", "main"],
		],
	);
	assert.equal(result.panels[0]?.query.kind === "json" && result.panels[0].query.args, args);
	assert.deepEqual(stages, [true, false, true, false, true]);
	assert.equal(
		page.calls.log.some((call) => call.method.toLowerCase().includes("dashboard")),
		false,
	);
});

it("requires an explicit replacement and a separate alias for a different query type", async () => {
	const page = await componentPage({
		facets: [{ name: strataPlugin.name, facet }],
		viewport: { width: 1200, height: 920, phone: false },
	});
	function Editor() {
		const [recipe, setRecipe] = useState(emptyRecipe);
		return <DashboardEditor recipe={recipe} onChange={setRecipe} />;
	}
	page.render(<Editor />);
	const press = async (name: string) => page.user.click(await page.screen.findByRole("button", { name }));
	const fill = async (name: string, value: string) =>
		fireEvent.input(await page.screen.findByRole("textbox", { name }), { target: { value } });
	await fill("Dashboard title", "Draft");
	await fill("Panel title", "One");
	await press("Add panel");
	await fill("Panel title", "Two");
	await page.user.click(page.screen.getByText("Query type"));
	await page.user.click(await page.screen.findByRole("menuitemradio", { name: /Datadog/ }));
	await press("Replace query");
	await page.screen.findByText(/Use separate aliases/);
	await press("New alias");
	await fill("New source alias", "secondary");
	await press("Use alias");
	await fill("Metric query", "avg:fixture_only{zone:${zone}}");
	await fill("Formula (optional)", "query0 * 2");
	await press("Add filter");
	await fill("Variable", "zone");
	await fill("Filter label", "Zone");
	await fill("Value", "west");
	await press("Export recipe");
	const output = await page.screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Portable JSON" });
	const result: DashboardRecipe = JSON.parse(output.value);
	assert.deepEqual(
		result.panels.map((p) => p.query.kind),
		["json", "datadog"],
	);
	assert.deepEqual(result.filters, [{ name: "zone", label: "Zone", value: "west" }]);
});
