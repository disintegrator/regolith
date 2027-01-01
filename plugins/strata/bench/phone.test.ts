import assert from "node:assert/strict";
import { after, it } from "node:test";
import { countTraffic, phoneNetwork } from "./traffic.ts";
import { type Browser, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { demo } from "../checkout.ts";
import { capturePage } from "./capture-page.ts";

const traffic = countTraffic();
after(() => {
	traffic.close();
});
const session = capturePage(PHONE, demo());
const plot = "[data-strata-plot]";
const ready = `document.querySelector('[data-strata-engine="blood"] ${plot}')?.checkVisibility() && document.querySelector('[data-strata-log]') && document.querySelector('[data-strata-span]')`;
const paint = "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(performance.now()))))";

async function tap(browser: Browser, selector: string) {
	await browser.evaluate(`document.querySelector('${selector}').scrollIntoView({block:'center',behavior:'instant'})`);
	await browser.settled(selector);
	const { x, y, width, height } = await browser.box(selector);
	const t = performance.now();
	await browser.call("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
	});
	await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	return t;
}

it("reports local first use; reconnects to the same capture with a warmed shell", async (t) => {
	const { page, address } = session();
	const { browser } = page;
	await page.open(address);
	assert.deepEqual(page.server.errors, []);
	await browser.wait(`document.querySelector("[data-strata-engine]") || location.pathname.endsWith("/settings")`);
	assert.ok(!(await browser.evaluate(`location.pathname.endsWith("/settings")`)));
	await browser.wait(ready);
	const local = await browser.evaluate<number>(paint);
	const localHeap = await browser.call("Runtime.getHeapUsage");
	await browser.wait("navigator.serviceWorker.controller !== null");
	await browser.call("Network.enable");
	const profile = phoneNetwork;
	await browser.call("Network.emulateNetworkConditions", { ...profile, offline: true });
	await browser.wait("!navigator.onLine");
	const reconnected = traffic.since(page.server.port);
	const start = performance.now();
	await browser.call("Network.emulateNetworkConditions", { ...profile, offline: false });
	await browser.wait("navigator.onLine");
	await page.open(address);
	assert.deepEqual(page.server.errors, []);
	await browser.wait(`document.querySelector("[data-strata-engine]") || location.pathname.endsWith("/settings")`);
	assert.ok(!(await browser.evaluate(`location.pathname.endsWith("/settings")`)));
	await browser.wait(ready);
	const reopened = await browser.evaluate<number>(paint);
	const elapsed = performance.now() - start;
	const metrics = await browser.evaluate(`({width:innerWidth,height:innerHeight,touch:navigator.maxTouchPoints,
		resourceBytes:performance.getEntriesByType('resource').reduce((s,r)=>s+r.transferSize,0),
		plots:document.querySelectorAll('${plot}').length, documentWidth:document.documentElement.scrollWidth})`);
	t.diagnostic(
		JSON.stringify({
			local,
			reopened,
			elapsed,
			wire: reconnected(),
			metrics,
			localHeap,
			reopenedHeap: await browser.call("Runtime.getHeapUsage"),
		}),
	);
});

it("can touch the plot then zoom, with a named slider in the accessibility tree", async (t) => {
	const { page } = session();
	const { browser } = page;
	await browser.call("Accessibility.enable");
	const start = await tap(browser, plot);
	await browser.wait(
		`document.querySelector('${plot}')?.ariaValueNow > 0 && !document.querySelector('[data-strata-zoom]')?.disabled`,
	);
	await browser.evaluate(paint);
	const selectMs = performance.now() - start;
	const { nodes } = (await browser.call("Accessibility.getFullAXTree")) as {
		nodes: {
			role?: { value: string };
			description?: { value: string };
			name?: { value: string };
			value?: { value: unknown };
			properties?: { name: string; value: { value: unknown } }[];
		}[];
	};
	const name = await browser.evaluate<string>(`document.querySelector('${plot}').ariaLabel`);
	const slider = nodes.find((node) => node.role?.value === "slider" && node.name?.value === name);
	assert.ok(slider);
	const text = slider.properties?.find((property) => property.name === "valuetext")?.value.value;
	const dom = await browser.evaluate(`document.querySelector('${plot}').ariaValueText`);
	assert.ok(dom);
	assert.equal(slider.value?.value, 12);
	assert.match(slider.description?.value ?? "", /14:05:00/);
	const touch = await tap(browser, "[data-strata-zoom]");
	await browser.wait(
		`document.querySelector('[data-strata-reset]') && document.querySelector('${plot}')?.ariaValueMin === document.querySelector('${plot}')?.ariaValueMax`,
	);
	await browser.evaluate(paint);
	t.diagnostic(
		JSON.stringify({
			selectMs,
			zoomMs: performance.now() - touch,
			slider: slider.name?.value,
			description: slider.description?.value,
			value: slider.value?.value,
			text,
			dom,
			namedButtons: nodes.filter((node) => node.role?.value === "button" && node.name?.value).length,
		}),
	);
});

it("marks a zoomed sample, drafts privately, and inspects another mark by touch", async (t) => {
	const { page } = session();
	const { browser } = page;
	const editor = "textarea[data-strata-comment]";
	const start = await tap(browser, "[data-strata-mark]");
	await browser.wait(`document.querySelector('[data-strata-review] ${editor}')?.checkVisibility()`);
	await browser.evaluate(paint);
	const markMs = performance.now() - start;
	const mark = await browser.evaluate<string>("document.querySelector('[data-strata-review]').dataset.strataReview");
	assert.match(await browser.text("[data-strata-review]"), /14:05/);
	await tap(browser, editor);
	const draft = "Inspect this bucket";
	await browser.call("Input.insertText", { text: draft });
	await browser.wait(`document.querySelector('${editor}').value===${JSON.stringify(draft)}`);
	const toggle = "[data-strata-tray-toggle]";
	const inspect = async (id: string) => {
		await tap(browser, toggle);
		await browser.wait(`document.querySelectorAll('[data-strata-anchor]').length===3`);
		const picked = await tap(browser, `[data-strata-anchor="${id}"]`);
		await browser.wait(
			`document.querySelector('[data-strata-review="${id}"] ${editor}') && document.querySelector('${toggle}').ariaExpanded==='false'`,
		);
		await browser.evaluate(paint);
		return performance.now() - picked;
	};
	const other = await browser.evaluate<string>(
		`document.querySelector('[data-strata-panel="trace"] [data-strata-marker]').dataset.strataMarker`,
	);
	const inspectMs = await inspect(other);
	assert.equal(await browser.evaluate(`document.querySelector('${editor}').value`), "");
	assert.ok(await browser.evaluate(`document.querySelector('[data-strata-span="payment"]').ariaPressed==='true'`));
	assert.equal(
		await browser.evaluate(`document.querySelectorAll('[data-strata-log][aria-pressed="true"]').length`),
		2,
	);
	const restoreMs = await inspect(mark);
	assert.equal(await browser.evaluate(`document.querySelector('${editor}').value`), draft);
	assert.equal(await browser.evaluate(`document.querySelector('${plot}').ariaValueNow`), "12");
	assert.equal(await browser.evaluate(`document.querySelectorAll('[data-strata-thread]').length`), 0);
	t.diagnostic(JSON.stringify({ markMs, inspectMs, restoreMs, heap: await browser.call("Runtime.getHeapUsage") }));
	assert.deepEqual(await browser.leave(), []);
	assert.deepEqual(page.server.errors, []);
});
