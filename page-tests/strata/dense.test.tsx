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

// Compare the CSS the browser actually resolved, not palette indices. Gamut clipping and rounding
// can make distinct OKLCH strings the same painted color on an sRGB display.
function palette(slider: HTMLElement, keys: HTMLElement[]) {
	const canvas = document.createElement("canvas");
	canvas.width = keys.length;
	canvas.height = 1;
	const paint = canvas.getContext("2d");
	assert.ok(paint);
	const colors = keys.map((keyButton, i) => {
		const id = keyButton.dataset.strataSeries;
		const path = slider.querySelector(`path[data-strata-series-id="${id}"]`);
		const key = keyButton.querySelector("span[data-color]");
		assert.ok(path && path.getAttribute("d") && key, `curve and swatch for ${id}`);
		const style = getComputedStyle(path);
		assert.notEqual(style.stroke, "none", id);
		assert.equal(style.stroke, getComputedStyle(key).borderBlockStartColor, id);
		assert.equal(style.opacity, "1", id);
		paint.fillStyle = style.stroke;
		paint.fillRect(i, 0, 1, 1);
		return style.stroke;
	});
	const pixels = paint.getImageData(0, 0, keys.length, 1).data;
	assert.equal(new Set(new Uint32Array(pixels.buffer)).size, keys.length, "distinct painted colors");
	return colors;
}

it("keeps 50 distinct curves and matching legend keys in both themes during narrow-panel keyboard inspection", async () => {
	const page = await componentPage({
		facets: [{ name: "regolith.strata", facet }],
		viewport: { width: 360, height: 800, phone: true },
		colorScheme: "light",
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
	const chart = slider();
	const hover = (clientX: number) =>
		chart.dispatchEvent(
			new PointerEvent("pointermove", { bubbles: true, isPrimary: true, pointerType: "mouse", clientX }),
		);
	const bounds = chart.getBoundingClientRect();
	hover(bounds.left);
	const list = await waitFor(() => {
		const element = panel.querySelector<HTMLElement>("[data-strata-hover]");
		assert.ok(element);
		return element;
	});
	assert.equal(list.querySelectorAll("[data-color]").length, 50);
	assert.ok(list.scrollHeight > list.clientHeight);
	assert.equal(list.lastElementChild?.querySelector("strong")?.textContent, "49 count");
	chart.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, cancelable: true }));
	assert.ok(list.scrollTop > 0);
	hover(bounds.right);
	await waitFor(() => assert.equal(list.lastElementChild?.querySelector("strong")?.textContent, "63 count"));
	chart.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, isPrimary: true }));
	await waitFor(() => assert.ok(!list.isConnected));
	const group = within(panel).getByRole("group", { name: "50 series" });
	assert.ok(group.scrollHeight > group.clientHeight);
	assert.equal(group.scrollWidth, group.clientWidth);
	const keys = within(group).getAllByRole("button", { pressed: true });
	assert.equal(keys.length, 50);
	const light = palette(slider(), keys);
	const last = () => slider().querySelector('path[data-strata-series-id="s49"]')!;
	document.documentElement.dataset.colorScheme = "dark";
	const dark = palette(slider(), keys);
	const originalWidth = parseFloat(getComputedStyle(last()).strokeWidth);
	assert.notDeepEqual(dark, light, "theme changes the plotted palette");
	keys[0].focus();
	await page.user.keyboard("{ArrowUp}");
	assert.equal(document.activeElement, keys[49]);
	await page.user.keyboard("{Enter}");
	assert.equal(slider().querySelectorAll("path").length, 1);
	assert.ok(last());
	assert.ok(parseFloat(getComputedStyle(last()).strokeWidth) > originalWidth);
	assert.equal(keys[0].ariaPressed, "false");
	await page.user.keyboard("{ArrowDown}{Shift>}{Enter}{/Shift}");
	assert.equal(slider().querySelectorAll("path").length, 2);
	assert.equal(keys[0].ariaPressed, "true");
	await page.user.keyboard("{Shift>}");
	await page.user.click(keys[0]);
	await page.user.keyboard("{/Shift}");
	assert.equal(slider().querySelectorAll("path").length, 1);
	assert.ok(last());
	assert.equal(panel.scrollWidth, panel.clientWidth);
	await page.user.click(keys[49]);
	assert.deepEqual(palette(slider(), keys), dark);
	document.documentElement.dataset.colorScheme = "light";
	assert.deepEqual(palette(slider(), keys), light);
	const multi = within(panel).getByRole("button", { name: "Toggle multiple series" });
	await page.user.click(multi);
	await page.user.click(keys[0]);
	assert.equal(slider().querySelectorAll("path").length, 49);
	assert.equal(keys[0].ariaPressed, "false");
	await page.user.click(within(panel).getByRole("button", { name: "Reset series" }));
	assert.equal(slider().querySelectorAll("path").length, 50);
	await page.user.click(multi);
	await page.user.click(keys[49]);
	slider().focus();
	await page.user.keyboard("{End}");
	await waitFor(() => assert.match(slider().ariaValueText ?? "", /sample-49-.*63/));
	assert.equal(panel.querySelector("[data-strata-readout]")?.children.length, 1);
});
