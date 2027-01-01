// roam-test: server page-tests/strata-bench/server.ts
// Opt in only. Rank on the Node side as in density.ts, then time a supplied board, not the source or RPC.
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { rankedHistory } from "../../../plugins/strata/bench/history.node.ts";
import { BoardKind, BoardView } from "../../../plugins/strata/contract.ts";
import type { Capture } from "../../../plugins/strata/model.ts";
import { strataPlugin } from "../../../plugins/strata/plugin.ts";
import facet from "../../../plugins/strata/web.tsx";

async function drawn(id: string) {
	const deadline = performance.now() + 2000;
	while (performance.now() < deadline) {
		await new Promise(requestAnimationFrame);
		const board = document.querySelector<HTMLElement>(`[data-strata-capture="${id}"]`);
		const plot = board?.querySelector<HTMLElement>("[data-strata-plot]");
		if (!board || !plot?.checkVisibility()) continue;
		const width = Math.ceil(plot.getBoundingClientRect().width);
		if (!width || plot.querySelector("svg")?.viewBox.baseVal.width !== width) continue;
		if (plot.querySelectorAll('svg path[d]:not([d=""])').length !== 8) continue;
		const dom = performance.now();
		await new Promise(requestAnimationFrame);
		return { board, width, dom, frame: performance.now() };
	}
	throw new Error("Expected all eight ranked paths at measured plot width");
}

for (const days of [1, 7, 30]) {
	for (const count of [1000, 10000]) {
		it(`renders the eight returned lines from ${count} series over ${days} days`, async () => {
			const { publication, outputBytes } = await rankedHistory(days, count);
			const page = await componentPage({ facets: [{ name: strataPlugin.name, facet }] });
			const id = await page.make(BoardKind, { name: "Ranked history", input: { publication } });
			const data = page.calls.holdAnswer(BoardKind, "capture");
			const review = page.calls.holdAnswer(BoardKind, "review");
			page.show(id, BoardView);
			const [answer] = await Promise.all([data.answered, review.answered]);
			const capture = answer as Capture;
			const start = performance.now();
			data.release();
			review.release();
			const { board, width, dom, frame } = await drawn(capture.id);
			assert.equal(capture.frames.truncated, true);
			assert.deepEqual(capture.frames.series, publication.frames.series);
			assert.match(board.textContent ?? "", /Results truncated/);
			assert.deepEqual(
				Array.from(
					board.querySelectorAll<HTMLElement>("[data-strata-series]"),
					(node) => node.dataset.strataSeries,
				),
				publication.frames.series.map((line) => line.id),
			);
			console.log(
				JSON.stringify({
					days,
					count,
					outputBytes,
					width,
					engine: board.dataset.strataEngine,
					domMs: dom - start,
					nextFrameMs: frame - start,
				}),
			);
		});
	}
}
