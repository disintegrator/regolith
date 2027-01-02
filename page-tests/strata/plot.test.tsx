// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import { demo } from "../../plugins/strata/checkout.ts";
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
					series: ["output", "input", "absent"],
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
				series("absent", "bytes", []),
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
		["output", "input", "absent"],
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
	const empty = await page.screen.findByRole("button", { name: "absent" });
	await page.user.click(empty);
	await waitFor(() => assert.equal(document.querySelectorAll("[data-strata-plot]").length, 1));
	assert.equal(empty.getAttribute("aria-pressed"), "true");
	await page.user.click(empty);
	await waitFor(() => assert.equal(document.querySelectorAll("[data-strata-plot]").length, 2));
	const current = document.querySelector<HTMLElement>("[data-strata-plot]");
	assert.ok(current);
	assert.match(current.ariaValueText ?? "", /output .* -3 bytes/);
	assert.equal(current.querySelectorAll('path:not([d=""])').length, 2);
});

it("zooms inside a ten-second bucket while reading its original timestamp and maintaining the typed interval", async () => {
	const page = await componentPage({ facets: [{ name: "regolith.strata", facet }] });
	page.show(await page.make(BoardKind, { name: "Checkout", input: {} }), BoardView);
	await page.screen.findByRole("slider");
	const find = (key: string) => {
		const node = document.querySelector<HTMLInputElement>(`[data-strata-${key}]`);
		assert.ok(node);
		return node;
	};
	for (const [field, value] of [
		["from", "14:05:03.000"],
		["to", "14:05:04.000"],
	]) {
		const input = find(field);
		await page.user.clear(input);
		await page.user.type(input, value);
	}
	await page.user.click(find("times"));
	await page.user.click(find("zoom"));
	await waitFor(() => assert.ok(document.querySelector("[data-strata-reset]")));
	const slider = find("plot");
	assert.equal(slider.ariaValueMin, slider.ariaValueMax);
	assert.match(slider.ariaValueText ?? "", /14:05:00\.000/);
	assert.ok(slider.querySelector('path:not([d=""])'));
	slider.focus();
	await page.user.keyboard("{Enter}");
	assert.equal(find("from").value, "14:05:03.000");
	assert.equal(find("to").value, "14:05:04.000");
});

it("opens a marked derived series on its original aligned clock without adding any source read", async () => {
	const page = await componentPage({ facets: [{ name: "regolith.strata", facet }] });
	const { definition } = demo();
	definition.transforms = [
		{ id: "change", left: "current", right: "previous", operation: "difference", label: "Hourly change" },
	];
	definition.panels = [{ kind: "plot", id: "change", series: ["change"], title: "Change", input: "series" }];
	definition.links = [];
	page.show(await page.make(BoardKind, { name: "Change", input: { publication: { definition } } }), BoardView);
	const plot = await page.screen.findByRole("slider");
	plot.focus();
	await page.user.keyboard("{Home}{ArrowRight>12/}{Enter}");
	await waitFor(() => assert.match(plot.ariaValueText ?? "", /2643 ms/));
	await page.user.click(await page.screen.findByRole("button", { name: "Add evidence" }));
	await waitFor(() => assert.ok(document.querySelector("[data-strata-comment]")));
	await page.user.click(await page.screen.findByRole("button", { name: "Close review" }));
	await page.user.click(await page.screen.findByRole("button", { name: "Open evidence 1" }));
	await waitFor(() => assert.match(page.screen.getByRole("slider").ariaValueText ?? "", /2643 ms/));
	assert.equal(document.querySelectorAll("[data-strata-series]").length, 1);
	assert.equal(page.calls.log.filter((c) => c.method === "poll").length, 0);
});
