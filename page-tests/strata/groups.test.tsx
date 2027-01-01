// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { demo } from "../../plugins/strata/checkout.ts";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import facet from "../../plugins/strata/web.tsx";

async function open(phone = false) {
	const page = await componentPage({
		facets: [{ name: strataPlugin.name, facet }],
		viewport: phone ? { width: 360, height: 720, phone } : { width: 1680, height: 940, phone },
	});
	const publication = demo();
	const { definition } = publication;
	const [plot, trace, logs] = definition.panels;
	// Declaration order expresses dependencies. Panel order determines the first visible child at every level.
	definition.groups = [
		{ id: "time", title: "Latency", layout: "grid" },
		{ id: "detail", title: "Investigation", layout: "column" },
		{ id: "hidden", title: "Empty group", layout: "column", parent: "detail" },
		{ id: "events", title: "Trace and events", layout: "row", parent: "detail" },
	];
	definition.panels = [
		{ ...trace, group: "events" },
		{ ...plot, group: "time", width: "half" },
		{ ...trace, id: "root", title: "Independent", collapsed: true },
		{ ...logs, id: "extra", title: "Details", group: "detail", width: "half", collapsed: true },
		{ ...logs, group: "events" },
		{ ...plot, id: "other", title: "Comparison", group: "time", width: "half", collapsed: true },
		{ ...plot, id: "wide", title: "Overview", group: "time", width: "full", collapsed: true },
	];
	const board = await page.things.make({
		workspace: page.team,
		kind: BoardKind.name,
		by: { kind: "person", person: page.person },
		name: "Nested",
		input: { publication },
	});
	page.show(board, BoardView);
	await page.screen.findByRole("group", { name: "Trace and events" });
	return page;
}

function order() {
	return Array.from(
		document.querySelectorAll<HTMLElement>("[data-strata-panel]"),
		(panel) => panel.dataset["strataPanel"],
	);
}

function bounds(id: string) {
	const panel = document.querySelector(`[data-strata-panel="${id}"]`);
	assert.ok(panel, `panel ${id}`);
	return panel.getBoundingClientRect();
}

it("orders nested siblings by first panel, names their shared scope and respects row, column and grid widths", async () => {
	const page = await open();
	assert.deepEqual(order(), ["trace", "logs", "extra", "trend", "other", "wide", "root"]);
	const parent = page.screen.getByRole("group", { name: "Investigation" });
	const row = page.screen.getByRole("group", {
		name: "Trace and events",
		description: /checkout · eu-west · 2026-12-08 14:03–14:07 UTC/,
	});
	assert.ok(parent.contains(row));
	assert.equal(document.querySelectorAll("[data-strata-group]").length, 3);
	assert.ok(!page.screen.queryByText("Empty group"));
	assert.equal(bounds("trace").top, bounds("logs").top);
	assert.ok(bounds("trace").right < bounds("logs").left);
	assert.ok(bounds("extra").top >= row.getBoundingClientRect().bottom);
	assert.equal(bounds("extra").width, parent.getBoundingClientRect().width);
	assert.equal(bounds("trend").top, bounds("other").top);
	assert.ok(bounds("wide").width > bounds("trend").width * 2);
	assert.equal(bounds("wide").width, bounds("root").width);
});

it("keeps keyboard focus on the original control through focus and restore", async () => {
	const page = await open();
	const focus = page.screen.getByRole("button", { name: "Focus Payment events" });
	const original = order();
	const full = bounds("root").width;
	focus.focus();
	await page.user.keyboard("{Enter}");
	const restore = await page.screen.findByRole("button", { name: "Show all panels" });
	assert.ok(document.activeElement === restore && focus === restore);
	assert.deepEqual(order(), ["logs"]);
	assert.ok(!document.querySelector("[data-strata-group]"));
	assert.equal(bounds("logs").width, full);
	await page.user.keyboard(" ");
	await page.screen.findByRole("group", { name: "Trace and events" });
	assert.deepEqual(order(), original);
	assert.ok(document.activeElement === focus);
	assert.equal(page.calls.log.filter(({ method }) => method === "capture").length, 1);
});

it("stacks both rows and half-width grids on phones and opens evidence in its original nested panel", async () => {
	const page = await open(true);
	for (const id of ["trace", "logs", "trend", "other"]) {
		assert.equal(bounds(id).width, bounds("root").width);
		assert.ok(bounds(id).left >= 0 && bounds(id).right <= 360);
	}
	assert.ok(bounds("logs").top >= bounds("trace").bottom);
	assert.ok(bounds("other").top >= bounds("trend").bottom);
	const marker = page.screen.getByRole("button", { name: "Open evidence 2" });
	marker.focus();
	await page.user.keyboard("{Enter}");
	await waitFor(() =>
		assert.ok(
			document.activeElement?.matches(
				'[data-strata-group="events"] [data-strata-panel="trace"] [data-strata-review]',
			),
		),
	);
	assert.ok(document.querySelector('[data-strata-panel="logs"] [data-strata-log="retry-1"][aria-pressed="true"]'));
	await page.user.click(page.screen.getByRole("button", { name: "Close review" }));
	await waitFor(() => assert.ok(document.activeElement === marker));
});
