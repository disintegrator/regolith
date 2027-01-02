// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor, within } from "@testing-library/dom";
import styles from "../../plugins/strata/board.module.css";
import { DashboardPanels } from "../../plugins/strata/dashboard-panels.tsx";
import type { Series } from "../../plugins/strata/model.ts";
import type { DashboardRecipe } from "../../plugins/strata/source/dashboard-recipe.ts";
import facet from "../../plugins/strata/web.tsx";

it("keeps all 50 curves in view and allows keyboard inspection of a long label on a narrow panel", async () => {
	const page = await componentPage({
		facets: [{ name: "regolith.strata", facet }],
		viewport: { width: 360, height: 800, phone: true },
	});
	const recipe: DashboardRecipe = {
		version: 1,
		title: "Samples",
		minutes: 15,
		refresh: 0,
		filters: [],
		panels: ["many", "few"].map((id) => ({
			id,
			title: id,
			source: "sample",
			display: "line",
			unit: "count",
			aggregation: "sum",
			query: {
				kind: "json",
				args: '{"from":"${from}","to":"${to}"}',
				rows: "rows",
				time: "t",
				value: "v",
				timestamp: "ms",
			},
		})),
	};
	const window = { from: epochOf(60000), to: epochOf(960000) };
	const series: Series[] = Array.from({ length: 50 }, (_, i) => ({
		id: `s${i}`,
		label: `sample-${i}-${"x".repeat(96)}`,
		aggregation: "sum",
		unit: "count",
		offsetMs: 0,
		stepMs: 60000,
		samples: Array.from({ length: 15 }, (_, j) => ({ at: epochOf(window.from + j * 60000), value: i + j })),
	}));
	const panels = [
		{ id: "many", series },
		{ id: "few", series: series.slice(0, 8).map((s) => ({ ...s, label: s.id })) },
	];
	page.render(
		<div className={styles.board}>
			<div className={styles.scroller}>
				<DashboardPanels recipe={recipe} result={{ createdAt: window.to, window, panels }} hold={() => {}} />
			</div>
		</div>,
	);
	const panel = await page.screen.findByRole("region", { name: "many" });
	const summary = panel.querySelector("summary");
	assert.ok(summary);
	const slider = () => within(panel).getByRole("slider");
	assert.ok(slider().getBoundingClientRect().top - panel.getBoundingClientRect().top < 300);
	assert.equal(panel.scrollWidth, panel.clientWidth);
	assert.equal(slider().querySelectorAll("path").length, 50);
	assert.equal(
		within(page.screen.getByRole("region", { name: "few" })).getAllByRole("button", { name: /^s\d$/ }).length,
		8,
	);
	summary.focus();
	await page.user.keyboard("{Enter}");
	const group = await within(panel).findByRole("radiogroup");
	assert.ok(group.scrollHeight > group.clientHeight);
	assert.equal(group.scrollWidth, group.clientWidth);
	const radios = within(group).getAllByRole("radio");
	assert.equal(radios.length, 50);
	radios[0].focus();
	await page.user.keyboard("{ArrowUp}");
	await waitFor(() => assert.ok(summary.textContent?.includes(series[49].label)));
	assert.equal(document.activeElement, radios[49]);
	assert.equal(panel.scrollWidth, panel.clientWidth);
	assert.equal(slider().querySelectorAll('path:not([d=""])').length, 50);
	assert.equal(slider().querySelector("svg")?.lastElementChild?.getAttribute("data-current"), "true");
	slider().focus();
	await page.user.keyboard("{End}");
	await waitFor(() => assert.match(slider().ariaValueText ?? "", /sample-49-.*63/));
	assert.equal(panel.querySelector("[data-strata-readout]")?.children.length, 1);
});
