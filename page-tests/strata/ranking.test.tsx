// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import styles from "../../plugins/strata/board.module.css";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import { DashboardPanels } from "../../plugins/strata/dashboard-panels.tsx";
import { data, ids, peak, mean, rankedCapture } from "../../plugins/strata/test/ranking-samples.ts";
import type { DashboardRecipe } from "../../plugins/strata/source/dashboard-recipe.ts";
import facet from "../../plugins/strata/web.tsx";

const pageFor = () =>
	componentPage({ facets: [{ name: "regolith.strata", facet }], viewport: { width: 360, height: 800, phone: true } });
async function evidence() {
	const page = await pageFor();
	const publication = rankedCapture();
	page.show(
		await page.things.make({
			workspace: page.team,
			kind: BoardKind.name,
			by: { kind: "person", person: page.person },
			name: "Local samples",
			input: { publication },
		}),
		BoardView,
	);
	await page.screen.findByRole("slider");
	return page;
}

async function dashboard() {
	const page = await pageFor();
	const { window, blocks } = data(15, 60_000);
	const recipe: DashboardRecipe = {
		version: 1,
		title: "Local",
		minutes: 15,
		refresh: 0,
		filters: [],
		panels: [
			{
				id: "dense",
				title: "Activity",
				source: "fixture",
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
			},
		],
	};
	const series = blocks.map(({ start, values, ...line }) => ({
		...line,
		samples: values.map((value, i) => ({ at: epochOf(start + line.stepMs * i), value })),
	}));
	const draw = (rows: typeof series) =>
		page.render(
			<div className={styles.board}>
				<div className={styles.scroller}>
					<DashboardPanels
						chartsFirst
						recipe={recipe}
						result={{ createdAt: window.to, window, panels: [{ id: "dense", series: rows }] }}
						hold={() => {}}
					/>
				</div>
			</div>,
		);
	draw(series);
	await page.screen.findByRole("slider");
	return { page, series, draw };
}

const legendKeys = () => [...document.querySelectorAll<HTMLButtonElement>("button[data-strata-series]")];
const paths = () => [...document.querySelectorAll<SVGPathElement>("path[data-strata-series-id]")];
const selection = () => document.querySelector<SVGPathElement>('path[data-highlighted="true"]')?.dataset.strataSeriesId;
const reads = (page: ComponentPage) =>
	page.calls.log
		.filter(({ method }) =>
			/^(capture|review|poll|supply|rerun|prepareDashboard|refreshDashboard|dashboardSources|dashboardTools)$/.test(
				method,
			),
		)
		.map(({ method }) => method);

async function open(page: ComponentPage) {
	const summary = document.querySelector<HTMLElement>("details[data-strata-display] summary");
	assert.ok(summary);
	summary.focus();
	await page.user.keyboard("{Enter}");
	const search = await page.screen.findByRole<HTMLInputElement>("searchbox", { name: "Filter series" });
	const mode = page.screen.getByRole<HTMLSelectElement>("combobox", { name: "Show series" });
	const panel = search.closest<HTMLElement>("[data-strata-panel]");
	assert.ok(panel);
	assert.deepEqual(
		Array.from(mode.options, (option) => option.text),
		["All series", "Top 5 by peak", "Top 5 by mean"],
	);
	const palette = new Map(paths().map((path) => [path.dataset.strataSeriesId, getComputedStyle(path).stroke]));
	assert.equal(palette.size, ids.length);
	const shows = async (expected: string[]) => {
		await waitFor(() =>
			assert.deepEqual(
				legendKeys().map((node) => node.dataset.strataSeries),
				expected,
			),
		);
		assert.equal(paths().length, expected.length);
		assert.deepEqual(new Set(paths().map((path) => path.dataset.strataSeriesId)), new Set(expected));
		for (const path of paths())
			assert.equal(
				getComputedStyle(path).stroke,
				palette.get(path.dataset.strataSeriesId),
				path.dataset.strataSeriesId,
			);
		assert.ok(panel.scrollWidth <= panel.clientWidth + 1, "narrow legend fits the panel");
	};
	await shows(ids);
	const rank = async (value: "mean" | "peak") => {
		mode.focus();
		await page.user.keyboard(value === "mean" ? "{End}" : "{Home}{ArrowDown}");
		assert.equal(mode.value, value);
	};
	const filter = async (text: string) => {
		await page.user.clear(search);
		await page.user.keyboard(text);
	};
	return { summary, search, mode, shows, rank, filter };
}

it("ranks the dense dashboard by mean or peak, filters before ranking and restores the hidden choice", async () => {
	const { page } = await dashboard();
	const { summary, search, mode, shows, rank, filter } = await open(page);
	legendKeys()[0].focus();
	await page.user.keyboard("{ArrowUp}{Enter}");
	assert.equal(selection(), "hidden");
	await rank("peak");
	await shows(peak);
	assert.equal(selection(), undefined);
	assert.ok(page.screen.getByText("Selected series hidden: Floor mild"));
	assert.match(page.screen.getByRole("slider").ariaValueText ?? "", /Fast start/);
	await rank("mean");
	await shows(mean);
	assert.ok(page.screen.getByText(/5 of 12 series/));
	await filter(" fLOor ");
	await shows(["zero", "hidden", "cold"]);
	await rank("peak");
	await shows(["zero", "hidden", "cold"]);
	assert.equal(selection(), "hidden");
	await filter("absent");
	await shows([]);
	assert.ok(page.screen.getByText("No values to rank in this range."));
	await filter("unknown");
	await shows([]);
	assert.ok(page.screen.getByText("No matching series."));
	assert.equal(page.screen.queryByRole("slider"), null);
	summary.focus();
	await page.user.keyboard("{Enter}");
	await page.user.click(page.screen.getByRole("button", { name: "Reset series" }));
	await shows(ids);
	assert.equal(document.activeElement, summary);
	assert.equal(mode.value, "all");
	assert.equal(search.value, "");
	assert.equal(selection(), "hidden");
	assert.deepEqual(reads(page), []);
});

it("reranks frozen evidence on zoom and restores a cited series without rereading the capture", async () => {
	const page = await evidence();
	const { shows, rank, mode, search } = await open(page);
	const before = reads(page);
	assert.equal(before.filter((method) => method === "capture").length, 1);
	await rank("peak");
	await shows(peak);
	await rank("mean");
	await shows(mean);
	const slider = page.screen.getByRole("slider");
	slider.focus();
	await page.user.keyboard("{End}{Enter}");
	const zoom = document.querySelector<HTMLElement>("[data-strata-zoom]");
	assert.ok(zoom);
	await page.user.click(zoom);
	await shows(["late", "gaps", "flat", "tiedZ", "tiedA"]);
	assert.equal(selection(), "gaps");
	const reset = document.querySelector<HTMLElement>("[data-strata-reset]");
	assert.ok(reset);
	await page.user.click(reset);
	await shows(mean);
	await page.user.type(search, "Tied");
	await shows(["tiedZ", "tiedA"]);
	await page.user.click(page.screen.getByRole("button", { name: "Open evidence 1" }));
	await waitFor(() => assert.equal(selection(), "cold"));
	await shows(ids);
	assert.equal(mode.value, "all");
	assert.equal(search.value, "");
	assert.deepEqual(reads(page), before);
});

it("clears stale filtering on replacement columns even when the clock and series IDs are reused", async () => {
	const { page, series, draw } = await dashboard();
	const { shows, rank, filter, search, mode } = await open(page);
	await rank("mean");
	await filter("Tied");
	await shows(["tiedZ", "tiedA"]);
	const next = structuredClone(series);
	for (const sample of next[0].samples) sample.value = Number.MAX_SAFE_INTEGER;
	draw(next);
	await shows(ids);
	assert.ok(search.isConnected, "the same legend remained mounted");
	assert.equal(search.value, "");
	assert.equal(mode.value, "all");
	await rank("mean");
	await shows(["gaps", "tiedZ", "tiedA", "steady", "burst"]);
	assert.ok(page.screen.getByText(/Skipped 1 series: the sum exceeds/));
	assert.deepEqual(reads(page), []);
});
