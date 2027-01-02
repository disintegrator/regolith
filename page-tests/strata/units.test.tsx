// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import type { Publication } from "../../plugins/strata/model.ts";
import facet from "../../plugins/strata/web.tsx";

const cases = [
	{ unit: "bytes", label: "Payload", value: 41_250_032_894, readout: "41.3 GB", suffix: " GB" },
	{ unit: "count", label: "Arrivals", value: 1_234_567, readout: "1.23M", suffix: "M" },
	{ unit: "per-second", label: "Throughput", value: 1234, readout: "1.23k/s", suffix: "k/s" },
] as const;

it("fits one readable scale per narrow axis, shares the cursor and retains exact source values", async () => {
	const page = await componentPage({
		facets: [{ name: "regolith.strata", facet }],
		viewport: { width: 360, height: 800, phone: true },
	});
	const window = { from: epochOf(1000), to: epochOf(5000) };
	const publication: Publication = {
		definition: {
			scope: { window, stepMs: 1000, region: "east", service: "fixture" },
			links: [],
			panels: cases.map(({ unit, label }) => ({
				id: unit,
				title: label,
				kind: "plot",
				input: "series",
				series: [unit],
			})),
		},
		frames: {
			version: "fixture",
			coverage: window,
			truncated: false,
			events: [],
			logs: [],
			spans: [],
			series: cases.map(({ unit, label, value }) => ({
				id: unit,
				label,
				aggregation: "sum",
				unit,
				offsetMs: 0,
				stepMs: 1000,
				samples: [1, value, null, 0].map((value, index) => ({ at: epochOf(window.from + 1000 * index), value })),
			})),
		},
	};
	page.show(await page.make(BoardKind, { name: "Amounts", input: { publication } }), BoardView);
	await page.screen.findByRole("button", { name: "Throughput" });
	const plots = document.querySelectorAll<HTMLElement>("[data-strata-plot]");
	assert.equal(plots.length, cases.length);
	plots[0].focus();
	await page.user.keyboard("{Home}{ArrowRight}");
	await waitFor(() =>
		assert.ok(plots[0].ariaValueText?.includes(cases[0].readout), plots[0].ariaValueText ?? "byte readout"),
	);
	for (const [i, { suffix, readout, label, value }] of cases.entries()) {
		const slider = plots[i];
		assert.ok(slider.ariaValueText?.includes(readout), slider.ariaValueText ?? label);
		const axis = slider.closest("[data-strata-panel]")?.querySelector<HTMLElement>("[data-strata-y-axis]");
		assert.ok(axis);
		const ticks = Array.from(axis.querySelectorAll("span"));
		assert.ok(ticks.length >= 3);
		const labels = ticks.map((node) => node.innerText);
		assert.equal(new Set(labels).size, labels.length);
		assert.ok(
			labels.every((tick) => tick.endsWith(suffix)),
			labels.join(" / "),
		);
		assert.equal(labels.at(-1), `0${suffix}`);
		const bounds = slider.getBoundingClientRect();
		assert.ok(bounds.width > 100 && bounds.right <= document.documentElement.clientWidth, `${label} plotting space`);
		for (const tick of ticks) {
			const box = tick.getBoundingClientRect();
			assert.ok(box.width > 0 && box.left >= 0 && box.right <= bounds.left, `${label} tick fits beside chart`);
			assert.ok(tick.scrollWidth <= tick.clientWidth, `${label} tick not clipped`);
		}
		await page.user.click(page.screen.getByRole("button", { name: `Exact values · ${label}` }));
		await page.screen.findByText(String(value));
	}
	plots[0].focus();
	await page.user.keyboard("{Home}{ArrowRight>2/}");
	await waitFor(() =>
		assert.ok(
			[...plots].every((plot) => plot.ariaValueText?.includes("No sample")),
			"gap has no scaled value",
		),
	);
});
