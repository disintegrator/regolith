// roam-test: server page-tests/strata-bench/server.ts
// Opt in from the repository root (omit taskset or change its CPU list on other hosts):
// PI_ROAM_CASE_MS=5000 timeout 60 taskset -c 8-11 node --disable-warning=ExperimentalWarning \
//   --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=5000 --test-force-exit \
//   --test-concurrency=1 page-tests/strata-bench/run/ranking.test.tsx
// Synthetic, one mounted Trend in Chromium StrictMode. Not a source read, a board visit or a paint deadline.
// Time the actual zoom click (including ranking and the open legend), not data setup, menu changes or resets.
// DOM = mutation observed; geometry also forces layout and SVG bounds. Quantiles are descriptive; p99 is max.
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { useState } from "react";
import { summary } from "../../../plugins/strata/bench/summary.ts";
import wasm from "../../../plugins/strata/blood/strata.wasm?url";
import type { Scene } from "../../../plugins/strata/board-view.tsx";
import styles from "../../../plugins/strata/board.module.css";
import { unpack } from "../../../plugins/strata/columns.ts";
import { bloodEngine, type Engine, type EngineStats, jsEngine } from "../../../plugins/strata/engine-core.ts";
import { highlights } from "../../../plugins/strata/inspection.ts";
import type { Block, Capture, Focus, Interval, Panel } from "../../../plugins/strata/model.ts";
import type { SeriesMode } from "../../../plugins/strata/plot-ranking.ts";
import { plotCursor } from "../../../plugins/strata/plot.ts";
import { Trend } from "../../../plugins/strata/trend.tsx";
import facet from "../../../plugins/strata/web.tsx";

const warmups = 4;
const rounds = 20;
const stepMs = 60_000;
const at = (i: number) => epochOf(Date.UTC(2026, 0, 1) + i * stepMs);
const panel: Extract<Panel, { kind: "plot" }> = { id: "workers", title: "Requests", kind: "plot", input: "series" };

function fixture(count: number, length: number) {
	const window = { from: at(0), to: at(length) };
	// Gaps and moving peaks, but every line has data in every measured window.
	const blocks: Block[] = Array.from({ length: count }, (_, s) => ({
		id: `s${s}`,
		label: `Pool ${s % 4} worker ${s}`,
		unit: "count",
		aggregation: "sum",
		stepMs,
		offsetMs: 0,
		start: window.from,
		values: Array.from({ length }, (_, i) =>
			(i * 5 + s) % 37 === 0 ? null : 10 + ((s * 83 + i * 13) % 313) + ((i + s) % 23 === 0 ? 600 : 0),
		),
	}));
	const capture: Capture = {
		id: "fixture",
		createdAt: window.to,
		revision: 1,
		definition: { scope: { window, stepMs, service: "api", region: "a" }, panels: [panel], links: [] },
		frames: {
			version: "v1",
			coverage: window,
			truncated: false,
			series: [],
			blocks,
			logs: [],
			spans: [],
			events: [],
		},
	};
	return { capture, blocks, length, window };
}

// Every scored viewport changes: keep the numeric buffers hot without just replaying two cached SVG projections.
function range(length: number, round: number) {
	const start = 1 + ((round * 17) % Math.floor(length / 4));
	const end = length - 1 - ((round * 23) % Math.floor(length / 5));
	return { start, end, interval: { from: at(start), to: at(end) } };
}

function Chart({ data, engine }: { data: ReturnType<typeof fixture>; engine: Engine }) {
	const { blocks, window, length, capture } = data;
	const [series] = useState(() => (engine === jsEngine ? blocks.map(unpack) : []));
	const [cursor] = useState(plotCursor);
	const [{ round, zoom }, set] = useState<{ round: number; zoom?: Interval }>({ round: 0 });
	const { interval } = range(length, round);
	const focus: Focus = { panel: panel.id, selection: { interval }, zoom };
	// Supply the next selection on Reset. Trend itself owns its menu, ranking, legend, zoom and rendering.
	const update = (next: Focus) => set(next.zoom ? { round, zoom: next.zoom } : { round: round + 1 });
	const shared = { engine, cursor, focus, update, reveal: 0 };
	// Like samples.test.tsx, supply only the read-only subset of Scene. No server, route or publishing capabilities.
	const evidence: Pick<Scene, keyof typeof shared | "capture" | "review" | "lights"> | undefined =
		engine === jsEngine
			? undefined
			: {
					...shared,
					capture,
					review: { anchors: [], threads: [] },
					lights: highlights(engine, capture, focus.selection),
				};
	return (
		<section className={styles.panel} style={{ width: 640 }}>
			<Trend
				panel={panel}
				scene={
					!evidence
						? {
								...shared,
								window,
								series,
								controls: "compact",
								lights: { intervals: [interval] },
								noData: "No data",
							}
						: (evidence as Scene)
				}
			/>
		</section>
	);
}

// Independent, stable reference from original buckets, outside timing (including source-order ties).
function expected(blocks: Block[], mode: SeriesMode, start: number, end: number) {
	if (mode === "all") return blocks.map(({ id }) => id);
	const scores = blocks.map(({ id, values }) => {
		const finite = values.slice(start, end).filter((value) => value !== null);
		return { id, score: mode === "peak" ? Math.max(...finite) : finite.reduce((a, b) => a + b, 0) / finite.length };
	});
	return scores
		.sort((a, b) => b.score - a.score)
		.slice(0, 5)
		.map(({ id }) => id);
}

function check(ids: string[]) {
	const legend = document.querySelectorAll<HTMLInputElement>("details[open] input[data-strata-series]");
	const paths = document.querySelectorAll<SVGPathElement>("[data-strata-plot] svg path");
	assert.deepEqual(
		Array.from(legend, (node) => node.dataset.strataSeries),
		ids,
	);
	assert.deepEqual(
		Array.from(paths, (node) => node.dataset.strataSeriesId),
		ids,
	);
	assert.ok(
		Array.from(paths).every((node) => node.getAttribute("d")),
		"every path has geometry",
	);
	return paths.length;
}

// Observe the new slider bounds, not a timer or an unrelated mutation. Remounts can resize the SVG.
function click(action: "zoom" | "reset", start: number, end: number) {
	const button = document.querySelector<HTMLButtonElement>(`[data-strata-${action}]`);
	assert.ok(button && !button.disabled, `${action} enabled`);
	return new Promise<{ dom: number; geometry: number; width: number }>((resolve, reject) => {
		const observer = new MutationObserver(() => {
			const plot = document.querySelector<HTMLElement>("[data-strata-plot]");
			if (plot?.ariaValueMin !== String(start) || plot.ariaValueMax !== String(end - 1)) return;
			const svg = plot.querySelector("svg");
			if (!svg?.querySelector("path[d]")) return;
			const dom = performance.now() - before;
			const width = Math.ceil(plot.getBoundingClientRect().width);
			if (!width || svg.viewBox.baseVal.width !== width || !svg.getBBox().width) return;
			const geometry = performance.now() - before;
			observer.disconnect();
			clearTimeout(timer);
			resolve({ dom, geometry, width });
		});
		const timer = setTimeout(() => {
			observer.disconnect();
			reject(new Error(`No ${action} plot for buckets [${start}, ${end}) at measured width`));
		}, 1000);
		observer.observe(document.body, {
			subtree: true,
			childList: true,
			attributeFilter: ["aria-valuemin", "aria-valuemax", "viewBox"],
		});
		const before = performance.now();
		button.click();
	});
}

for (const [group, count, length] of [
	["dashboard", 100, 60],
	["evidence", 64, 720],
] as const) {
	for (const mode of ["all", "peak", "mean"] as const) {
		it(`zooms one ${group} Trend, ${count} × ${length}, ${mode}`, async () => {
			const page = await componentPage({
				facets: [{ name: "regolith.strata", facet }],
				viewport: { width: 1200, height: 1024, phone: false },
			});
			const stats: EngineStats = { hits: 0, copies: 0, overflows: 0, fallbacks: 0 };
			// Component assets are on a separate loopback origin. Compile the checked-in asset before timing.
			const engine =
				group === "dashboard"
					? jsEngine
					: (await bloodEngine(await (await fetch(wasm)).arrayBuffer(), stats)).resident!();
			const data = fixture(count, length);
			page.render(<Chart data={data} engine={engine} />);
			const toggle = await page.screen.findByText(`Select series (${count})`, { exact: false, selector: "summary" });
			toggle.click();
			const menu = await page.screen.findByRole<HTMLSelectElement>("combobox", { name: "Show series" });
			const baseline = await waitFor(() => check(expected(data.blocks, "all", 0, length)));
			menu.value = mode;
			menu.dispatchEvent(new Event("change", { bubbles: true }));
			const initial = expected(data.blocks, mode, 0, length);
			const paths = await waitFor(() => check(initial));
			if (mode !== "all") assert.ok(paths === 5 && paths * 10 <= baseline, "at least 90% fewer paths");
			const dom: number[] = [],
				geometry: number[] = [],
				nextFrame: number[] = [];
			const winners = new Set<string>(),
				widths = new Set<number>();
			let plotReplacements = 0;
			for (let round = 0; round < warmups + rounds; round++) {
				const { start, end } = range(length, round);
				const ids = expected(data.blocks, mode, start, end);
				const prior = document.querySelector("[data-strata-plot]");
				assert.ok(prior);
				await new Promise(requestAnimationFrame);
				const before = performance.now();
				const sample = await click("zoom", start, end);
				// Two animation frames after the observed commit: a presentation proxy, not GPU timing.
				await new Promise(requestAnimationFrame);
				await new Promise(requestAnimationFrame);
				if (round >= warmups) {
					nextFrame.push(performance.now() - before);
					dom.push(sample.dom);
					geometry.push(sample.geometry);
					widths.add(sample.width);
					winners.add(ids.join(","));
					// A different active winner can remount the slider and remeasure its width.
					if (!prior.isConnected) plotReplacements++;
				}
				check(ids);
				await click("reset", 0, length);
				check(initial);
			}
			if (mode !== "all") assert.ok(winners.size > 1, "rankings actually change on zoom");
			if (group === "evidence") {
				assert.equal(engine.kind, "blood");
				assert.equal(stats.fallbacks + stats.overflows, 0);
				assert.ok(stats.hits > 0);
				if (mode !== "all") assert.ok(stats.topKs);
				if (mode === "mean") assert.ok(stats.aggregates);
			}
			console.log(
				JSON.stringify({
					group,
					count,
					length,
					engine: engine.kind,
					mode,
					baseline,
					paths,
					widths: [...widths],
					rankings: winners.size,
					plotReplacements,
					warmups,
					zoomDomMs: summary(dom),
					zoomGeometryMs: summary(geometry),
					zoomTwoFramesMs: summary(nextFrame),
				}),
			);
		});
	}
}
