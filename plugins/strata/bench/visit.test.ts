// A cold publication visit on a running, signed-in test Pi. Compare the same shell without the plugin.
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { countTraffic } from "./traffic.ts";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type Browser, DESKTOP, openPage, owner, TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
import { capturePage } from "./capture-page.ts";
import { denseBoard } from "./fixture.ts";
import { summary } from "./summary.ts";

// Subscribe before either server starts: a browser can reuse sockets from the sign-in page.
const traffic = countTraffic();
after(() => {
	traffic.close();
});
const session = capturePage(DESKTOP, { definition: denseBoard() });
const paint = "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(performance.now()))))";
const loaded = `performance.getEntriesByType('resource').some(r => r.name.includes('/web/plugins.'))`;
async function cold(browser: Browser) {
	await browser.call("Network.enable");
	await browser.call("Network.setBypassServiceWorker", { bypass: true });
	await browser.call("Network.setCacheDisabled", { cacheDisabled: true });
}
async function resources(browser: Browser) {
	return browser.evaluate<{ shell: number; wasm: number; all: number }>(`(()=>{
		const entries = performance.getEntriesByType('resource');
		const sum=(match)=>entries.filter(r=>match.test(r.name)).reduce((n,r)=>n+r.encodedBodySize,0);
		return {shell:sum(/\\/web\\/plugins\\./), wasm:sum(/\\.wasm$/), all:sum(/./)};
	})()`);
}
async function memory(browser: Browser) {
	const { usedSize, backingStorageSize, embedderHeapUsedSize } = (await browser.call("Runtime.getHeapUsage")) as {
		usedSize: number;
		backingStorageSize: number;
		embedderHeapUsedSize: number;
	};
	return { usedSize, backingStorageSize, embedderHeapUsedSize, hostRSS: process.memoryUsage().rss };
}

it("samples the bundled shell without Strata", async (t) => {
	const baseline = await openPage({ plugins: [TEST_MODEL_PROVIDER], viewport: DESKTOP, as: owner }, context);
	try {
		await cold(baseline.browser);
		const transferred = traffic.since(baseline.server.port);
		await baseline.open("/");
		await baseline.browser.wait(loaded);
		await baseline.browser.evaluate(paint);
		t.diagnostic(JSON.stringify({ without: { ...transferred(), ...(await resources(baseline.browser)) } }));
	} finally {
		await baseline.close(context);
	}
});

it("measures all 16 panels and 64 paths including uncached page assets", async (t) => {
	const { page, address } = session();
	const { browser } = page;
	await cold(browser);
	await page.open("/");
	await browser.wait(loaded);
	await browser.evaluate(paint);
	const idle = await memory(browser);
	const ms: number[] = [];
	const samples = [];
	for (let i = 0; i < 3; i++) {
		const transferred = traffic.since(page.server.port);
		await page.open(address);
		assert.deepEqual(page.server.errors, []);
		await browser.wait(
			`document.querySelectorAll('[data-strata-engine="blood"] [data-strata-plot]').length===16 && document.querySelectorAll('[data-strata-plot] path').length===64`,
		);
		ms.push(await browser.evaluate<number>(paint));
		samples.push({ ...transferred(), ...(await resources(browser)), ...(await memory(browser)) });
	}
	t.diagnostic(JSON.stringify({ idle, samples, ms: summary(ms) }));
	assert.deepEqual(await browser.leave(), []);
});

it("counts the full response to a real visibility catch-up and verifies unchanged geometry", async (t) => {
	const { page, address } = session();
	const { browser } = page;
	const live = address.replace(/\/capture\/[^?]+\?/, "/live?");
	assert.notEqual(live, address);
	await page.open(live);
	const ready = `document.querySelectorAll('[data-strata-engine="blood"][data-strata-preview] [data-strata-plot] path[d]').length===64`;
	const last = `document.querySelector('[data-strata-checked]')?.dateTime`;
	await browser.wait(`${ready} && ${last}`);
	await browser.evaluate(paint);
	// An initial check can fall on the next 30s bucket. Never count that full response as unchanged.
	for (let i = 0; i < 2; i++) {
		const before = await browser.evaluate<string>(`new Promise((resolve,reject)=>{
   const feed=document.querySelector('[data-strata-feed]');
   const timeout=setTimeout(()=>reject(new Error('Feed stayed visible')),1000);
   const observer=new IntersectionObserver(records=>{
    if(records.at(-1)?.isIntersecting)return;
    observer.disconnect();clearTimeout(timeout);
    const selector='[data-strata-plot] path';
    const paths=[...feed.querySelectorAll(selector)];
    const version=feed.querySelector('[data-strata-preview]').dataset.strataPreview;
    let writes=0;
    const geometry=new MutationObserver(records=>writes+=records.length);
    for(const path of paths)geometry.observe(path,{attributes:true,attributeFilter:['d']});
    globalThis.readDrawing=()=>{
     geometry.disconnect();
     const after=[...feed.querySelectorAll(selector)];
     return {unchanged:feed.querySelector('[data-strata-preview]').dataset.strataPreview===version,
      retained:after.filter((p,n)=>p===paths[n]).length,writes};
    };
    resolve(${last});
   });
   observer.observe(feed);
   feed.style.transform='translateX(-200vw)';
  })`);
		const response = traffic.since(page.server.port);
		await browser.evaluate(`document.querySelector('[data-strata-feed]').style.transform=''`);
		await browser.wait(`${ready} && ${last} && ${last}!==${JSON.stringify(before)}`);
		await browser.evaluate(paint);
		const { down, up } = response();
		const drawing = await browser.evaluate<{ unchanged: boolean; retained: number; writes: number }>(
			"globalThis.readDrawing()",
		);
		t.diagnostic(JSON.stringify({ up, down, ...drawing }));
		if (!drawing.unchanged) continue;
		assert.equal(drawing.retained, 64);
		assert.equal(drawing.writes, 0);
		assert.ok(up > 0 && down > 0);
		assert.deepEqual(await browser.leave(), []);
		return;
	}
	assert.fail("No unchanged result after two checks");
});
