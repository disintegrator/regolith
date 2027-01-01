// roam-test: server page-tests/strata-bench/server.ts
// Opt-in browser counterpart of bench/streams.ts. Supply immutable windows directly as in tail.test.tsx.
// A producer waits for each expected DOM commit: lag includes that backpressure, not network or paint.
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { summary } from "../../../plugins/strata/bench/summary.ts";
import type { Scene } from "../../../plugins/strata/board-view.tsx";
import { jsEngine } from "../../../plugins/strata/engine-core.ts";
import { LogTail } from "../../../plugins/strata/indices.ts";
import { highlights, indexFrames } from "../../../plugins/strata/inspection.ts";
import type { Capture, Focus, LogRow, Panel } from "../../../plugins/strata/model.ts";
import { LogPanel } from "../../../plugins/strata/panels.tsx";
import { plotCursor } from "../../../plugins/strata/plot.ts";
import { strataPlugin } from "../../../plugins/strata/plugin.ts";
import facet from "../../../plugins/strata/web.tsx";

const epoch = Date.UTC(2026, 0, 1);
const at = (n: number) => epochOf(epoch + n);
const panel: Panel = { id: "tail", title: "Events", kind: "rows", input: "logs" };
const entry = (n: number): LogRow => ({
	id: `r${n}`,
	at: at(n),
	service: "api",
	severity: "info",
	message: `request ${n}`,
});
const mounted = () => Array.from(document.querySelectorAll<HTMLElement>("[data-strata-log]"));

// No polling interval in the timing. The expected ID changes on every followed batch.
function newest(id: string) {
	return new Promise<number>((resolve, reject) => {
		const observer = new MutationObserver(() => {
			if (mounted().at(-1)?.dataset.strataLog !== id) return;
			const now = performance.now();
			observer.disconnect();
			clearTimeout(timer);
			resolve(now);
		});
		const timer = setTimeout(() => {
			observer.disconnect();
			reject(new Error(`Newest matching log row ${id} was not mounted`));
		}, 1000);
		observer.observe(document.body, { childList: true, subtree: true });
	});
}

for (const shape of ["steady", "bursty"]) {
	for (const query of ["delayed", "request"]) {
		it(`follows ${shape} updates with a ${query} filter across pause and eviction`, async () => {
			const page = await componentPage({ facets: [{ name: strataPlugin.name, facet }] });
			const stream = new LogTail();
			const cursor = plotCursor();
			let generation = 0;
			let holds = 0;
			const hold = () => {
				holds++;
				stream.pause();
			};
			function draw(focus: Focus = { selection: {} }) {
				const logs = [...stream.rows];
				const window = { from: logs[0]?.at ?? at(0), to: epochOf((logs.at(-1)?.at ?? epoch) + 1) };
				const capture: Capture = {
					id: `snapshot-${window.to}`,
					revision: 1,
					createdAt: window.to,
					definition: { scope: { window, stepMs: 1, service: "api", region: "a" }, panels: [panel], links: [] },
					frames: {
						version: "stream",
						coverage: window,
						truncated: false,
						events: [],
						series: [],
						spans: [],
						logs,
					},
				};
				const scene: Pick<
					Scene,
					| "capture"
					| "cursor"
					| "focus"
					| "hold"
					| "update"
					| "preview"
					| "reveal"
					| "review"
					| "lookup"
					| "lights"
				> = {
					capture,
					cursor,
					focus,
					hold,
					update: draw,
					reveal: generation,
					preview: { generation, hold, header: null },
					review: { anchors: [], threads: [] },
					lookup: indexFrames(capture.frames),
					lights: highlights(jsEngine, capture, focus.selection),
				};
				page.render(<LogPanel scene={scene as Scene} panel={panel} />);
			}
			draw();
			const field = await page.screen.findByPlaceholderText<HTMLInputElement>(
				"Filter events by text, ID, service or severity",
			);
			await page.user.type(field, query);
			const ui: number[] = [],
				lag: number[] = [];
			let next = 0,
				deliveries = 0,
				peak = 0,
				previousFrom = 0,
				notices = 0;
			let selected: HTMLElement | undefined;
			let resumeMs = 0;
			const origin = performance.now();
			for (let i = 0; i < 100; i++) {
				const due = origin + i * 10;
				const delay = Math.ceil(due - performance.now());
				if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
				if (i === 40) {
					assert.equal(holds, 0);
					selected = mounted().at(-1)!;
					selected.focus();
					await page.user.keyboard("{Enter}");
					await waitFor(() => assert.equal(selected?.ariaPressed, "true"));
					assert.ok(holds > 0);
					field.focus();
				}
				const count = shape === "steady" ? 100 : i % 10 === 9 ? 910 : 10;
				const chunk = Array.from({ length: count }, (_, j) => entry(next + j));
				next += count;
				const last = chunk.pop()!;
				const late = chunk.pop()!;
				chunk.push(last, late, last, { ...late, message: `delayed ${late.id}` });
				deliveries += chunk.length;
				stream.append(chunk);
				if (i >= 40 && i < 60) {
					assert.equal(stream.rows.at(-1)?.id, "r3999");
					assert.ok(selected?.isConnected && selected.ariaPressed === "true");
					continue;
				}
				if (i === 60) {
					stream.resume();
					generation++;
				}
				const expected = query === "delayed" ? late.id : last.id;
				const ready = newest(expected);
				const start = performance.now();
				draw();
				const dom = await ready;
				ui.push(dom - start);
				lag.push(dom - due);
				if (i === 60) {
					resumeMs = dom - start;
					assert.ok(!selected?.isConnected);
					assert.ok(!document.querySelector('[data-strata-log][aria-pressed="true"]'));
				}
				const rows = mounted();
				peak = Math.max(peak, rows.length);
				assert.ok(rows.length <= 50);
				assert.deepEqual(
					rows.map((row) => row.dataset.strataLog),
					stream.rows
						.filter((row) => row.message.includes(query))
						.slice(-50)
						.map((row) => row.id),
				);
				assert.ok(rows.at(-1)?.textContent?.includes(query === "delayed" ? `delayed ${late.id}` : last.message));
				assert.ok(document.activeElement === field);
				assert.equal(field.value, query);
				const from = Math.max(0, next - 2000);
				const left = Math.min(2000, from - previousFrom);
				const notice = Array.from(document.querySelectorAll('[role="status"]'), (node) => node.textContent).find(
					(text) => text?.includes("left this window"),
				);
				assert.equal(notice, left ? `${left} events left this window.` : undefined);
				if (left) notices++;
				previousFrom = from;
			}
			assert.equal(deliveries, 10200);
			assert.equal(ui.length, 80);
			assert.equal(stream.rows.length, 2000);
			assert.ok(stream.rows.every((row, i) => row.id === `r${8000 + i}`));
			if (query === "request") assert.equal(peak, 50);
			console.log(
				JSON.stringify({
					shape,
					query,
					deliveries,
					peak,
					notices,
					resumeMs,
					uiToDom: summary(ui),
					scheduledToDom: summary(lag),
				}),
			);
		});
	}
}
