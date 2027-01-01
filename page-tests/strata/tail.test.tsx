// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import type { Scene } from "../../plugins/strata/board-view.tsx";
import { demo } from "../../plugins/strata/checkout.ts";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import { jsEngine } from "../../plugins/strata/engine-core.ts";
import { highlights, indexFrames } from "../../plugins/strata/inspection.ts";
import type { Capture, Panel } from "../../plugins/strata/model.ts";
import { LogPanel } from "../../plugins/strata/panels.tsx";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import facet from "../../plugins/strata/web.tsx";

const facets = [{ name: strataPlugin.name, facet }];
const search = (page: ComponentPage) =>
	page.screen.findByPlaceholderText<HTMLInputElement>("Filter events by text, ID, service or severity");
const ids = () =>
	Array.from(document.querySelectorAll<HTMLElement>("[data-strata-log]"), (row) => row.dataset.strataLog);
const polls = (page: ComponentPage) => page.calls.log.filter(({ method }) => method === "poll");

it("keeps following while typing locally, pauses on row selection and keeps the query on resume", async () => {
	const page = await componentPage({ facets });
	page.show(await page.make(BoardKind, { name: "Following", input: { template: demo().definition } }), BoardView);
	const field = await search(page);
	await page.user.type(field, "retry");
	assert.deepEqual(ids(), ["retry-1", "retry-2"]);
	assert.ok(document.querySelector('[data-strata-mode="live"]'));
	assert.equal(polls(page).length, 1);
	const first = document.querySelector<HTMLElement>('[data-strata-log="retry-1"]');
	assert.ok(first);
	await page.user.click(first);
	await page.screen.findByText("Paused here");
	assert.equal(first.getAttribute("aria-pressed"), "true");
	await page.user.type(field, "-2");
	await page.screen.findByText("Search hides 1 selected event.");
	assert.deepEqual(ids(), ["retry-2"]);
	assert.equal(polls(page).length, 1);
	await page.user.click(page.screen.getByRole("button", { name: "Resume live" }));
	await waitFor(() => assert.equal(polls(page).length, 2));
	await page.loaded();
	assert.equal(field.value, "retry-2");
	assert.ok(field === (await search(page)));
	assert.deepEqual(ids(), ["retry-2"]);
	assert.ok(document.querySelector('[data-strata-mode="live"]'));
	assert.ok(!page.screen.queryByText(/Search hides/));
	assert.ok(!JSON.stringify(polls(page)).includes("retry-2"));
});

it("reports selected records filtered out of frozen evidence and reveals all of them on explicit restore", async () => {
	const page = await componentPage({ facets });
	page.show(await page.make(BoardKind, { name: "Evidence", input: {} }), BoardView);
	await page.user.click(await page.screen.findByRole("button", { name: "Open evidence 2" }));
	const restore = await page.screen.findByRole("button", { name: "Restore selection" });
	const field = await search(page);
	await page.user.type(field, "not in this capture");
	await page.screen.findByText("Search hides 2 selected events.");
	assert.equal(ids().length, 0);
	await page.user.click(restore);
	await waitFor(() => assert.equal(field.value, ""));
	assert.equal(document.querySelectorAll('[data-strata-log][aria-pressed="true"]').length, 2);
	assert.ok(!page.screen.queryByText(/Search hides/));
	assert.equal(polls(page).length, 0);
});

// Exercise the real panel with successive immutable snapshots. No clock, server response replacement or sample delay.
function windows(page: ComponentPage, hold: () => void) {
	const panel: Panel = { id: "tail", title: "Recent events", kind: "rows", input: "logs" };
	return (start: number, count: number, selected?: string[]) => {
		const at = (n: number) => epochOf(n * 1000);
		const window = { from: at(start), to: at(start + 240) };
		const capture: Capture = {
			id: `snapshot-${start}`,
			revision: 1,
			createdAt: window.to,
			definition: { scope: { window, stepMs: 1000, service: "queue", region: "east" }, panels: [panel], links: [] },
			frames: {
				version: "sample",
				coverage: window,
				truncated: false,
				events: [],
				series: [],
				spans: [],
				logs: Array.from({ length: count }, (_, i) => ({
					id: `event-${start + i}`,
					at: at(start + i),
					service: "queue",
					severity: (start + i) % 2 ? "info" : "warn",
					message: "Batch processed",
				})),
			},
		};
		const selection = selected ? { rows: selected } : {};
		const scene: Pick<Scene, "capture" | "hold" | "reveal" | "preview" | "focus" | "review" | "lookup" | "lights"> = {
			capture,
			hold,
			reveal: 0,
			preview: { generation: 0, hold, header: null },
			focus: { selection },
			review: { anchors: [], threads: [] },
			lookup: indexFrames(capture.frames),
			lights: highlights(jsEngine, capture, selection),
		};
		page.render(<LogPanel scene={scene as Scene} panel={panel} />);
	};
}

it("reapplies search to each window without losing focus across an empty result or retaining old rows", async () => {
	const page = await componentPage({ facets });
	let pauses = 0;
	const show = windows(page, () => pauses++);
	show(0, 6);
	const field = await search(page);
	await page.user.type(field, "warn");
	assert.deepEqual(ids(), ["event-0", "event-2", "event-4"]);
	assert.ok(!page.screen.queryByText(/left this window/));
	show(2, 6);
	await page.screen.findByText("2 events left this window.");
	assert.deepEqual(ids(), ["event-2", "event-4", "event-6"]);
	show(8, 0);
	await page.screen.findByText("No events in this window.");
	assert.ok(document.activeElement === field);
	assert.deepEqual(ids(), []);
	show(9, 2);
	await waitFor(() => assert.deepEqual(ids(), ["event-10"]));
	assert.ok(document.activeElement === field);
	assert.equal(field.value, "warn");
	assert.equal(pauses, 0);
});

it("shows the newest filtered page, pauses for paging and counts selections on other pages", async () => {
	const page = await componentPage({ facets });
	let pauses = 0;
	const show = windows(page, () => pauses++);
	show(0, 134);
	await page.user.type(await search(page), "warn");
	await page.screen.findByText("18–67 of 67 · 17 older results");
	const latest = ids();
	assert.equal(latest.length, 50);
	assert.equal(latest[0], "event-34");
	assert.equal(latest.at(-1), "event-132");
	assert.equal(pauses, 0);
	show(0, 134, ["event-0", "event-132"]);
	await page.screen.findByText("1 selected event on another page.");
	const previous = page.screen.getByRole("button", { name: "Previous rows" });
	previous.focus();
	await page.user.keyboard("{Enter}");
	await page.screen.findByText("1–17 of 67 · 50 results outside this page");
	assert.ok(pauses > 0);
	assert.equal(ids().length, 17);
	assert.deepEqual(
		ids().filter((id) => latest.includes(id)),
		[],
	);
	assert.ok(document.querySelector('[data-strata-log="event-0"][aria-pressed="true"]'));
	await page.user.click(page.screen.getByRole("button", { name: "Next rows" }));
	assert.deepEqual(ids(), latest);
});
