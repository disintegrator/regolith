// roam-test: server page-tests/strata-bench/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { denseBoard } from "../../../plugins/strata/bench/fixture.ts";
import { BoardKind, BoardView, type Poll } from "../../../plugins/strata/contract.ts";
import { strataPlugin } from "../../../plugins/strata/plugin.ts";
import facet from "../../../plugins/strata/web.tsx";

const plot = "[data-strata-plot]";
const paths = `${plot} path`;
const bytes = (poll: Poll) => new TextEncoder().encode(JSON.stringify(poll)).byteLength;
async function rendered(id: string) {
	await waitFor(() => {
		assert.equal(document.querySelector<HTMLElement>("[data-strata-preview]")?.dataset.strataPreview, id);
		assert.equal(document.querySelectorAll(paths).length, 64);
		const first = document.querySelector<HTMLElement>(plot);
		assert.ok(first && first.checkVisibility());
		assert.equal(first.getAttribute("role"), "slider");
		assert.equal(first.tabIndex, 0);
		assert.equal(first.querySelector("svg")?.viewBox.baseVal.width, Math.ceil(first.getBoundingClientRect().width));
	});
	await new Promise(requestAnimationFrame);
	await new Promise(requestAnimationFrame);
}

// Observe actual viewport crossings without changing the plot's layout width or document focus.
function crossing(surface: HTMLElement, visible: boolean) {
	return new Promise<void>((resolve, reject) => {
		const observer = new IntersectionObserver((entries) => {
			if (entries.at(-1)?.isIntersecting !== visible) return;
			observer.disconnect();
			clearTimeout(timeout);
			resolve();
		});
		const timeout = setTimeout(() => {
			observer.disconnect();
			reject(new Error(`No viewport crossing: visible=${visible}`));
		}, 1000);
		observer.observe(surface);
		surface.style.transform = visible ? "" : "translateX(-200vw)";
	});
}

it("holds one live response for emulated latency; checks known-ID catch-up and a filtered redraw", async () => {
	const page = await componentPage({ facets: [{ name: strataPlugin.name, facet }] });
	const id = await page.make(BoardKind, { name: "Synthetic live", input: { template: denseBoard() } });
	const first = page.calls.holdAnswer(BoardKind, "poll");
	const start = performance.now();
	page.show(id, BoardView);
	const initial = (await first.answered) as Poll;
	assert.ok(initial.snapshot);
	const held = performance.now();
	// Injected source + round-trip budget, not a readiness sleep. The real local query already completed.
	setTimeout(first.release, 200 + 50);
	await rendered(initial.id);
	const ready = performance.now();
	const feed = document.querySelector<HTMLElement>("[data-strata-feed]")!;
	const engine = document.querySelector<HTMLElement>("[data-strata-engine]")?.dataset.strataEngine;
	const reads = () => page.calls.log.filter((call) => call.method === "poll").length;
	assert.equal(reads(), 1);
	let known = initial.id;
	let unchanged = 0;
	const catches = [];
	// The first tick can cross a 30 s boundary. Accept a verified rollover and check the next catch-up too.
	for (let i = 0; i < 2 && !unchanged; i++) {
		const before = [...document.querySelectorAll(paths)];
		let writes = 0;
		const monitor = new MutationObserver((records) => {
			writes += records.length;
		});
		for (const path of before) monitor.observe(path, { attributes: true, attributeFilter: ["d"] });
		try {
			await crossing(feed, false);
			const tick = page.calls.holdAnswer(BoardKind, "poll");
			assert.equal(reads(), 1 + i);
			const resume = performance.now();
			await crossing(feed, true);
			const { args } = await tick.made;
			assert.equal((args[0] as { known: string }).known, known);
			const answer = (await tick.answered) as Poll;
			tick.release();
			await page.loaded();
			await rendered(answer.id);
			assert.equal(reads(), 2 + i);
			if (answer.id === known) {
				assert.equal(answer.snapshot, null);
				unchanged = bytes(answer);
				const after = [...document.querySelectorAll(paths)];
				assert.ok(after.every((path, n) => path === before[n]));
				assert.equal(writes, 0);
			} else {
				assert.equal(answer.snapshot?.id, answer.id);
				known = answer.id;
			}
			catches.push({ unchanged, ms: performance.now() - resume, writes });
		} finally {
			monitor.disconnect();
		}
	}
	assert.ok(unchanged > 0);
	await page.user.click(document.querySelector<HTMLElement>("[data-strata-filters]")!);
	await page.user.type(
		await waitFor(() => {
			const input = document.querySelector<HTMLInputElement>('[data-strata-field="region"]');
			assert.ok(input);
			return input;
		}),
		"-other",
	);
	const changed = page.calls.holdAnswer(BoardKind, "poll");
	await page.user.click(document.querySelector<HTMLElement>("[data-strata-apply]")!);
	assert.equal(((await changed.made).args[0] as { known?: string }).known, undefined);
	const result = (await changed.answered) as Poll;
	changed.release();
	assert.notEqual(result.id, known);
	assert.equal(result.snapshot?.definition.scope.region, "a-other");
	await rendered(result.id);
	assert.equal(reads(), 2 + catches.length);
	console.log(
		JSON.stringify({
			engine,
			firstLiveMs: ready - start,
			beforeDelay: held - start,
			firstBytes: bytes(initial),
			catches,
			changedBytes: bytes(result),
		}),
	);
});
