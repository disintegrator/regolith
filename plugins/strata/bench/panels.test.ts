import assert from "node:assert/strict";
import { it } from "node:test";
import { DESKTOP } from "@earendil-works/pi-roam/v1/testing";
import { capturePage } from "./capture-page.ts";
import { fixture } from "./fixture.ts";

const session = capturePage(DESKTOP, { definition: fixture(60, 3_600_000, 10_000) });
async function tall() {
	const { browser } = session().page;
	// A deliberately tall emulated viewport exposes all panels, not just 60 off-screen elements.
	await browser.call("Emulation.setDeviceMetricsOverride", {
		width: 1200,
		height: 42000,
		deviceScaleFactor: 1,
		mobile: false,
	});
}
it("measures first and last plotted panel on one tall viewport and one clock", async (t) => {
	const { page, address } = session();
	const { browser } = page;
	await tall();
	await browser.call("Page.addScriptToEvaluateOnNewDocument", {
		source: `{
		let first=false;
		const observer=new MutationObserver(()=>{
			const n=document.querySelectorAll('[data-strata-plot] svg path').length;
			if(!first && n) {performance.mark('first-plot'); first=true;}
			if(n===120){performance.mark('last-plot');observer.disconnect();}
		});
		observer.observe(document,{childList:true,subtree:true});
	}`,
	});
	await page.open(address);
	assert.deepEqual(page.server.errors, []);
	await browser.wait(
		`document.querySelector('[data-strata-engine="blood"]') && performance.getEntriesByName('last-plot').length`,
	);
	const result = await browser.evaluate<{
		first: number;
		last: number;
		visible: number;
		paint: number;
	}>(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve({
		first:performance.getEntriesByName('first-plot')[0].startTime,last:performance.getEntriesByName('last-plot')[0].startTime,
		visible:[...document.querySelectorAll('[data-strata-plot]')].filter(p=>{const r=p.getBoundingClientRect();return p.checkVisibility() && r.top>=0 && r.bottom<=innerHeight;}).length,
		paint:performance.now()
	}))))`);
	t.diagnostic(JSON.stringify(result));
	assert.equal(result.visible, 60);
	assert.deepEqual(await browser.leave(), []);
});

it("updates all sixty visible panels from one changed live window", async (t) => {
	const { page, address } = session();
	const { browser } = page;
	await tall();
	const live = address.replace(/\/capture\/[^?]+\?/, "/live?");
	assert.notEqual(live, address);
	await page.open(live);
	const plots = `document.querySelectorAll('[data-strata-preview] [data-strata-plot] svg path[d]')`;
	await browser.wait(`${plots}.length===120 && document.querySelector('[data-strata-engine="blood"]')`);
	await browser.click("[data-strata-filters]");
	await browser.type('input[data-strata-field="region"]', "x");
	await browser.wait(`document.querySelector('input[data-strata-field="region"]').value==='ax'`);
	await browser.evaluate(`{
  const frame=()=>document.querySelector('[data-strata-preview]');
  const before=frame().dataset.strataPreview;
  document.querySelector('[data-strata-apply]').addEventListener('click',()=>{
   performance.mark('apply');
   let first=false;
   const observer=new MutationObserver(()=>{
    const feed=frame();
    if(!feed||feed.dataset.strataPreview===before||!feed.querySelector('header').textContent.includes('api · ax'))return;
    const n=${plots}.length;
    if(n&&!first){first=true;performance.mark('new-first')}
    if(n===120){performance.mark('new-last');observer.disconnect()}
   });
   observer.observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['d']});
  },{once:true});
 }`);
	await browser.click("[data-strata-apply]");
	await browser.wait(`performance.getEntriesByName('new-last').length`);
	const updated = await browser.evaluate<{
		visible: number;
	}>(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
  const time=name=>performance.getEntriesByName(name)[0].startTime;
  const start=time('apply');
  const visible=[...document.querySelectorAll('[data-strata-plot]')].filter(p=>{const r=p.getBoundingClientRect();return p.checkVisibility()&&r.top>=0&&r.bottom<=innerHeight;}).length;
  resolve({first:time('new-first')-start,last:time('new-last')-start,visible,paint:performance.now()-start});
 })))`);
	t.diagnostic(JSON.stringify({ updated }));
	assert.equal(updated.visible, 60);
	assert.deepEqual(await browser.leave(), []);
	assert.deepEqual(page.server.errors, []);
});
