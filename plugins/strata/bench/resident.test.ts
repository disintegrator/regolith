// Optional, sequential, local-only. --expose-gc adds separately labelled collections BETWEEN phases;
// run without it for unperturbed figures. Only the in-process host, worker and driver count toward process CPU/RSS.
import assert from "node:assert/strict";
import { it } from "node:test";
import { type Browser, DESKTOP } from "@earendil-works/pi-roam/v1/testing";
import { capturePage } from "./capture-page.ts";
import { denseBoard } from "./fixture.ts";

const session = capturePage(DESKTOP, { definition: denseBoard() });
const paint = "new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))";
const root = '[data-strata-engine="blood"][data-strata-preview]';
const ready = `document.querySelector('${root} [data-strata-mode="live"]') && document.querySelectorAll('${root} [data-strata-plot]').length===16 && document.querySelectorAll('${root} [data-strata-plot] path').length===64`;

async function sample(browser: Browser) {
	const { usedSize, backingStorageSize } = (await browser.call("Runtime.getHeapUsage")) as {
		usedSize: number;
		backingStorageSize: number;
	};
	return { rss: process.memoryUsage.rss(), js: usedSize, backing: backingStorageSize };
}
type Memory = Awaited<ReturnType<typeof sample>>;
function delta(value: Memory, idle: Memory) {
	return { rss: value.rss - idle.rss, js: value.js - idle.js, backing: value.backing - idle.backing };
}
function peak(samples: Memory[]) {
	return {
		rss: Math.max(...samples.map((s) => s.rss)),
		js: Math.max(...samples.map((s) => s.js)),
		backing: Math.max(...samples.map((s) => s.backing)),
	};
}
function start() {
	return { time: performance.now(), cpu: process.cpuUsage() };
}
function cost(from: ReturnType<typeof start>) {
	const { user, system } = process.cpuUsage(from.cpu);
	return { wallMs: performance.now() - from.time, userMs: user / 1000, systemMs: system / 1000 };
}
async function observe(browser: Browser) {
	const samples = [];
	const from = start();
	for (let i = 0; i < 10; i++) {
		await browser.evaluate(paint);
		samples.push(await sample(browser));
	}
	return { ...cost(from), end: samples.at(-1)!, sampledPeak: peak(samples) };
}
async function retained(browser: Browser) {
	if (!globalThis.gc) return undefined;
	await browser.call("HeapProfiler.collectGarbage");
	globalThis.gc();
	return sample(browser);
}
let idle: Memory;
let collected: Memory | undefined;
const versions = new Set<string>();
const updates: Memory[] = [];
const timing: ReturnType<typeof cost>[] = [];

it("samples a warm signed-in shell with the worker and board already created", async (t) => {
	const { page } = session();
	const { browser } = page;
	await page.open("/");
	await browser.wait(
		`document.readyState==='complete' && navigator.serviceWorker.controller!==null && performance.getEntriesByType('resource').some(r=>r.name.includes('/web/plugins.'))`,
	);
	await browser.evaluate(paint);
	const shell = await observe(browser);
	idle = shell.end;
	collected = await retained(browser);
	t.diagnostic(JSON.stringify({ shell, postGC: collected }));
});

it("enters one live view and samples the same observation window with all 64 paths mounted", async (t) => {
	const { page, address } = session();
	const { browser } = page;
	const live = address.replace(/\/capture\/[^?]+\?/, "/live?");
	assert.notEqual(address, live);
	const from = start();
	await page.open(live);
	await browser.wait(ready);
	await browser.evaluate(paint);
	const opening = cost(from);
	versions.add(await browser.evaluate<string>(`document.querySelector('${root}').dataset.strataPreview`));
	const active = await observe(browser);
	const postGC = await retained(browser);
	t.diagnostic(
		JSON.stringify({
			opening,
			active,
			increment: delta(active.end, idle),
			postGC,
			postGCIncrement: postGC && collected && delta(postGC, collected),
		}),
	);
});

for (let batch = 0; batch < 2; batch++)
	it(`applies five distinct local region changes, pass ${batch + 1}`, async (t) => {
		const { page } = session();
		const { browser } = page;
		for (let i = 0; i < 5; i++) {
			const from = start();
			const region = "a" + "x".repeat(updates.length + 1);
			await browser.click("[data-strata-filters]");
			await browser.type('input[data-strata-field="region"]', "x");
			await browser.wait(`document.querySelector('input[data-strata-field="region"]').value==='${region}'`);
			await browser.click("[data-strata-apply]");
			await browser.wait(
				`${ready} && document.querySelector('${root} header').textContent.includes('api · ${region}')`,
			);
			await browser.evaluate(paint);
			const version = await browser.evaluate<string>(`document.querySelector('${root}').dataset.strataPreview`);
			assert.ok(!versions.has(version), "each filter rendered a new preview");
			versions.add(version);
			updates.push(await sample(browser));
			timing.push(cost(from));
		}
		t.diagnostic(JSON.stringify({ updates: updates.slice(-5), timing: timing.slice(-5) }));
	});

it("reports end and sampled peaks relative to the warm shell", async (t) => {
	const { page } = session();
	const { browser } = page;
	assert.equal(versions.size, 11);
	const end = updates.at(-1)!;
	const total = timing.reduce((sum, m) => ({
		wallMs: sum.wallMs + m.wallMs,
		userMs: sum.userMs + m.userMs,
		systemMs: sum.systemMs + m.systemMs,
	}));
	const sampledPeak = peak(updates);
	// Browser memory is budgeted as a sum at a single instant, not the sum of two independent highs.
	const highest = updates.reduce((best, sample) =>
		sample.js + sample.backing > best.js + best.backing ? sample : best,
	);
	const combined = delta(highest, idle);
	const postGC = await retained(browser);
	t.diagnostic(
		JSON.stringify({
			total,
			end,
			increment: delta(end, idle),
			sampledPeak,
			peakIncrement: delta(sampledPeak, idle),
			browserHigh: { change: updates.indexOf(highest) + 1, ...highest, increment: combined.js + combined.backing },
			postGC,
			postGCIncrement: postGC && collected && delta(postGC, collected),
		}),
	);
	assert.deepEqual(await browser.leave(), []);
	assert.deepEqual(page.server.errors, []);
});
