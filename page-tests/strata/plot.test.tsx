// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import type { Publication, Series } from "../../plugins/strata/model.ts";
import facet from "../../plugins/strata/web.tsx";

it("shares the inspector across distinct signals without carrying forward a missing final value", async () => {
	const page = await componentPage({ facets: [{ name: "regolith.strata", facet }] });
	const window = { from: epochOf(1000), to: epochOf(4000) };
	const series = (id: string, unit: Series["unit"], values: (number | null)[]): Series => ({
		id,
		label: id,
		aggregation: "sum",
		unit,
		offsetMs: 0,
		stepMs: 1000,
		samples: values.map((value, i) => ({ at: epochOf(1000 + i * 1000), value })),
	});
	const panel = { kind: "plot", input: "series" } as const;
	const publication: Publication = {
		definition: {
			scope: { window, stepMs: 1000, region: "east", service: "events" },
			links: [],
			panels: [
				{
					...panel,
					id: "changes",
					title: "Changes",
					series: ["output", "input"],
					display: "points",
					threshold: { unit: "bytes", value: -10 },
				},
				{ ...panel, id: "use", title: "Usage", series: ["usage"], display: "value" },
				{ ...panel, id: "empty", title: "Pending", series: ["empty"] },
			],
		},
		frames: {
			version: "fixture",
			coverage: window,
			truncated: false,
			events: [],
			logs: [],
			spans: [],
			series: [
				series("input", "bytes", [2, 4, 6]),
				series("usage", "%", [25, 50, null]),
				series("output", "bytes", [-3, -2, -1]),
				series("empty", "count", []),
			],
		},
	};
	page.show(await page.make(BoardKind, { name: "Local samples", input: { publication } }), BoardView);
	await page.screen.findByText("Threshold -10 bytes");
	await page.screen.findByText("Latest: No sample");
	await page.screen.findByText("No samples in this interval.");
	const plots = document.querySelectorAll<HTMLElement>("[data-strata-plot]");
	assert.equal(plots.length, 2);
	assert.deepEqual(
		Array.from(document.querySelectorAll('[data-strata-display="points"] [data-strata-series]'), (node) =>
			node.getAttribute("data-strata-series"),
		),
		["output", "input"],
	);
	plots[0].focus();
	await page.user.keyboard("{Home}{ArrowRight}");
	await waitFor(() => assert.match(plots[1].ariaValueText ?? "", /50%/));
	assert.match(plots[0].ariaValueText ?? "", /-2 bytes/);
	assert.ok(
		plots[1]
			.getAttribute("aria-describedby")
			?.split(" ")
			.some((id) => document.getElementById(id)?.textContent?.includes("50%")),
	);
	const rect = plots[0].getBoundingClientRect();
	plots[0].dispatchEvent(new PointerEvent("pointermove", { bubbles: true, isPrimary: true, clientX: rect.left }));
	await waitFor(() => assert.match(plots[1].ariaValueText ?? "", /25%/));
	plots[0].dispatchEvent(new PointerEvent("pointerout", { bubbles: true, isPrimary: true }));
	await waitFor(() => assert.match(plots[1].ariaValueText ?? "", /50%/));
	await page.user.keyboard("{End}");
	await waitFor(() => assert.match(plots[1].ariaValueText ?? "", /No sample/));
});
