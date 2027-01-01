// roam-test: server page-tests/strata-bench/server.ts
// Opt-in component stress, deliberately beyond the publication budget. No server mutation.
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useMemo, useState } from "react";
import { summary } from "../../../plugins/strata/bench/summary.ts";
import wasm from "../../../plugins/strata/blood/strata.wasm?url";
import type { Scene } from "../../../plugins/strata/board-view.tsx";
import { bloodEngine, type Engine } from "../../../plugins/strata/engine-core.ts";
import { plotCursor } from "../../../plugins/strata/plot.ts";
import { LogTail, TraceIndex } from "../../../plugins/strata/indices.ts";
import { expansion, highlights } from "../../../plugins/strata/inspection.ts";
import type { Capture, Focus, Panel } from "../../../plugins/strata/model.ts";
import { Waterfall, LogPanel } from "../../../plugins/strata/panels.tsx";
import { Trend } from "../../../plugins/strata/trend.tsx";
import facet from "../../../plugins/strata/web.tsx";

const epoch = Date.UTC(2026, 0, 1);
const at = (i: number) => epochOf(epoch + i * 1000);
const window = { from: at(0), to: at(10_000) };
function encode() {
	const panels: Panel[] = Array.from({ length: 6 }, (_, i) => ({
		id: `p${i}`,
		title: `Plot ${i}`,
		kind: "plot",
		input: "series",
		series: Array.from({ length: 100 }, (_, n) => n)
			.filter((n) => n % 6 === i)
			.map((n) => `s${n}`),
	}));
	panels.push(
		{ id: "trace", title: "Spans", kind: "waterfall", input: "spans" },
		{ id: "logs", title: "Rows", kind: "rows", input: "logs" },
	);
	const capture: Capture = {
		id: "fixture",
		createdAt: at(10_000),
		revision: 1,
		definition: {
			scope: { window, stepMs: 1000, service: "api", region: "a" },
			panels,
			links: [
				{ from: "p0", to: "trace", by: "interval" },
				{ from: "p0", to: "logs", by: "interval" },
			],
		},
		frames: {
			coverage: window,
			version: "v1",
			events: [],
			truncated: false,
			series: Array.from({ length: 100 }, (_, s) => ({
				id: `s${s}`,
				label: `Series ${s}`,
				unit: "ms",
				aggregation: "p99",
				stepMs: 1000,
				offsetMs: 0,
				samples: Array.from({ length: 10_000 }, (_, i) => ({
					at: at(i),
					value: (i + s) % 373 === 0 ? null : 300 + ((i * 97 + s) % 101),
				})),
			})),
			spans: Array.from({ length: 2_000 }, (_, i) => ({
				id: `s${i}`,
				name: `step ${i}`,
				traceId: "t",
				start: at(i * 5),
				durationMs: 10,
				status: "ok",
			})),
			logs: Array.from({ length: 10_000 }, (_, i) => ({
				id: `r${i}`,
				at: at(i),
				service: "api",
				message: `row ${i}`,
				severity: "info",
			})),
		},
	};
	return new TextEncoder().encode(JSON.stringify(capture));
}

function Panels({ capture, engine, initial }: { capture: Capture; engine: Engine; initial?: Focus }) {
	const [focus, update] = useState<Focus>(initial ?? { selection: { interval: { from: at(4000), to: at(5000) } } });
	const lights = useMemo(() => highlights(engine, capture, focus.selection), [capture, engine, focus.selection]);
	// Provide just the read-only panel inputs; no held capability, route or evidence marks.
	const [cursor] = useState(plotCursor);
	const lookup = useMemo(() => {
		const logs = new LogTail(Math.max(1, capture.frames.logs.length));
		logs.append(capture.frames.logs);
		return { logs, trace: new TraceIndex(capture.frames.spans) };
	}, [capture]);
	return (
		<div style={{ width: 1080 }}>
			{capture.definition.panels.map((panel) => {
				const scene: Pick<
					Scene,
					"capture" | "engine" | "lights" | "focus" | "update" | "cursor" | "lookup" | "review" | "open" | "close"
				> = {
					capture,
					cursor,
					lookup,
					engine,
					lights,
					focus,
					update,
					review: { anchors: [], threads: [] },
					open: () => {},
					close: () => {},
				};
				return (
					<section key={panel.id}>
						{panel.kind === "plot" ? (
							<Trend scene={scene as Scene} panel={panel} />
						) : panel.kind === "waterfall" ? (
							<Waterfall scene={scene as Scene} panel={panel} />
						) : (
							<LogPanel scene={scene as Scene} panel={panel} />
						)}
					</section>
				);
			})}
		</div>
	);
}

async function painted(condition: () => boolean, label: string) {
	const deadline = performance.now() + 2000;
	do {
		await new Promise(requestAnimationFrame);
		if (performance.now() > deadline) throw new Error(`No ${label}`);
	} while (!condition());
	const dom = performance.now();
	await new Promise(requestAnimationFrame);
	return dom;
}

// Optional, Chromium-specific and often bucketed or cached across phases. This samples the browser JS heap,
// not process RSS, a retained size, or a reliable accounting of backing stores, Wasm, DOM and GPU allocations.
function usedHeapBytes() {
	const bytes = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize;
	return typeof bytes === "number" && Number.isFinite(bytes) ? bytes : null;
}

it("decodes and draws eight panels; measures keyboard cursor and linked zoom to next paint", async () => {
	const page = await componentPage({ facets: [{ name: "regolith.strata", facet }] });
	const frames: number[] = [];
	let last = await new Promise<number>(requestAnimationFrame);
	for (let i = 0; i < 10; i++) {
		const next = await new Promise<number>(requestAnimationFrame);
		frames.push(next - last);
		last = next;
	}
	const beforeFixture = usedHeapBytes();
	const encoded = encode();
	const afterEncode = usedHeapBytes();
	const start = performance.now();
	// Pi component tests serve their bundle on a separate loopback origin, unlike the actual page.
	const engine = await bloodEngine(await (await fetch(wasm)).arrayBuffer());
	const loaded = performance.now();
	const capture: Capture = JSON.parse(new TextDecoder().decode(encoded));
	const decoded = performance.now();
	page.render(<Panels capture={capture} engine={engine} />);
	const plots = () => document.querySelectorAll<HTMLElement>("[data-strata-plot]");
	const drawn = () =>
		plots().length === 6 &&
		[...plots()].every(
			(plot) => plot.querySelector("svg")?.viewBox.baseVal.width === Math.ceil(plot.getBoundingClientRect().width),
		) &&
		document.querySelectorAll("[data-strata-plot] path").length === 100 &&
		!!document.querySelector("[data-strata-span]") &&
		!!document.querySelector("[data-strata-log]");
	await painted(drawn, "initial panels");
	const cold = performance.now() - start;
	const afterCold = usedHeapBytes();
	const old = plots()[0];
	const warmStart = performance.now();
	const again: Capture = JSON.parse(new TextDecoder().decode(encoded));
	const warmDecode = performance.now() - warmStart;
	page.render(<Panels key="warm" capture={again} engine={engine} />);
	await painted(() => !old.isConnected && drawn(), "fresh decode with initialized engine");
	const warm = performance.now() - warmStart;
	const afterWarm = usedHeapBytes();
	const plot = plots()[0];
	const cursorDOM: number[] = [],
		cursor: number[] = [],
		zoom: number[] = [];
	for (let i = 0; i < 24; i++) {
		const next = Number(plot.ariaValueNow) + 1;
		const t = performance.now();
		plot.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		const dom = await painted(() => [...plots()].every((p) => Number(p.ariaValueNow) === next), "cursor");
		cursorDOM.push(dom - t);
		cursor.push(performance.now() - t);
	}
	const afterCursor = usedHeapBytes();
	for (let i = 0; i < 6; i++) {
		const button = document.querySelector<HTMLButtonElement>(
			i % 2 === 0 ? "[data-strata-zoom]" : "[data-strata-reset]",
		)!;
		const t = performance.now();
		button.click();
		await painted(
			() => drawn() && [...plots()].every((p) => Number(p.ariaValueMax) === (i % 2 === 0 ? 4999 : 9999)),
			"six plot redraws",
		);
		zoom.push(performance.now() - t);
	}
	const afterZoom = usedHeapBytes();
	// Do not instrument the original frame timings. A separate warm pass checks the linked cursor
	// DOM updates without forcing layout or interpreting a JS timestamp as presentation.
	const linked = [...plots()];
	assert.equal(linked.length, 6);
	const cursors = linked.map((slider) => slider.querySelector<HTMLElement>(':scope > span[aria-hidden="true"]')!);
	const dispatch: number[] = [],
		mutation: number[] = [];
	for (let i = 0; i < 24; i++) {
		const next = Number(linked[0].ariaValueNow) + 1;
		const previous = cursors.map((node) => node.style.insetInlineStart);
		const event = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true });
		let observed: number | undefined;
		const monitor = new MutationObserver(() => {
			if (
				observed === undefined &&
				linked.every(
					(slider, n) => Number(slider.ariaValueNow) === next && cursors[n].style.insetInlineStart !== previous[n],
				)
			)
				observed = performance.now();
		});
		for (const slider of linked)
			monitor.observe(slider, { subtree: true, attributes: true, attributeFilter: ["aria-valuenow", "style"] });
		try {
			const t = performance.now();
			linked[0].dispatchEvent(event);
			dispatch.push(performance.now() - t);
			await painted(() => observed !== undefined, "six linked cursor mutations");
			assert.ok(observed !== undefined);
			mutation.push(observed - t);
		} finally {
			monitor.disconnect();
		}
	}
	// Synthetic expanded component stress only. The encoded buffer (bytes below) survives both decodes;
	// the warm decode overlaps the first mounted capture. No forced GC: fixture churn may still be present.
	const absoluteBytes = {
		beforeFixture,
		afterEncode,
		afterCold,
		afterWarm,
		afterCursor,
		afterZoom,
		afterMutation: usedHeapBytes(),
	};
	const readings = Object.values(absoluteBytes).filter((n) => n !== null);
	const distinct = new Set(readings).size;
	const delta = (sample: number | null) =>
		distinct < 2 || sample === null || beforeFixture === null ? null : sample - beforeFixture;
	assert.equal(engine.kind, "blood");
	console.log(
		JSON.stringify({
			frames: summary(frames),
			bytes: encoded.length,
			componentHeap: {
				source: "performance.memory.usedJSHeapSize",
				absoluteBytes,
				distinct,
				deltaFromBeforeFixtureBytes: { afterCold: delta(afterCold), afterWarm: delta(afterWarm) },
			},
			load: loaded - start,
			decode: decoded - loaded,
			cold,
			warm,
			warmDecode,
			width: plots()[0].clientWidth,
			cursorDOM: summary(cursorDOM),
			cursor: summary(cursor),
			dispatch: summary(dispatch),
			mutation: summary(mutation),
			zoom: summary(zoom),
		}),
	);
});

it("jumps to the last leaf without mounting its full tree", async () => {
	const page = await componentPage({ facets: [{ name: "regolith.strata", facet }] });
	const engine = await bloodEngine(await (await fetch(wasm)).arrayBuffer());
	for (const shape of ["wide", "deep"]) {
		const capture: Capture = {
			id: shape,
			createdAt: at(10_000),
			revision: 1,
			definition: {
				scope: { window, stepMs: 1000, service: "api", region: "a" },
				panels: [{ kind: "waterfall", id: "trace", title: "Spans", input: "spans" }],
				links: [],
			},
			frames: {
				version: "trace",
				coverage: window,
				truncated: false,
				series: [],
				events: [],
				logs: [],
				spans: Array.from({ length: 50_000 }, (_, i) => ({
					id: `${shape}${i}`,
					name: `step ${i}`,
					parent: i ? `${shape}${shape === "wide" ? 0 : i - 1}` : undefined,
					traceId: "t",
					start: epochOf(epoch + i),
					durationMs: 50_000 - i,
					status: "ok",
				})),
			},
		};
		const span = `${shape}49999`;
		const start = performance.now();
		page.render(
			<Panels
				key={shape}
				capture={capture}
				engine={engine}
				initial={{ selection: { span }, expanded: expansion({ selection: { span } }, capture.frames.spans) }}
			/>,
		);
		await painted(() => !!document.querySelector(`[data-strata-span="${span}"][aria-pressed="true"]`), shape);
		const mounted = document.querySelectorAll("[data-strata-span]").length;
		assert.equal(mounted, 50);
		const ms = performance.now() - start;
		// A separate unselected tree exercises the actual search, tab order, keyboard activation and reveal.
		page.render(<Panels key={`${shape}-keyboard`} capture={capture} engine={engine} initial={{ selection: {} }} />);
		await painted(() => !!document.querySelector(`[data-strata-span="${shape}0"]`), `${shape} unselected tree`);
		const search = await page.screen.findByPlaceholderText("Find spans by name, ID or status");
		assert.ok(!document.querySelector(`[data-strata-span="${span}"]`));
		search.focus();
		await page.user.keyboard("x");
		await page.screen.findByText("No matches. Try a different search.");
		await page.user.keyboard("{Backspace}");
		assert.equal((search as HTMLInputElement).value, "");
		assert.ok(!page.screen.queryByText(/No matches|Show match/));
		await page.user.keyboard("49999");
		const hit = await page.screen.findByRole("button", { name: "Show match 1 of 1" });
		await page.user.tab();
		if (document.activeElement !== hit) await page.user.tab();
		assert.equal(document.activeElement, hit);
		const enter = performance.now();
		await page.user.keyboard("{Enter}");
		await painted(
			() => !!document.querySelector(`[data-strata-span="${span}"][aria-pressed="true"]`),
			`${shape} keyboard jump`,
		);
		const keyboardMs = performance.now() - enter;
		assert.equal(document.querySelectorAll("[data-strata-span]").length, 50);
		console.log(JSON.stringify({ shape, mounted, ms, keyboardMs }));
	}
});
