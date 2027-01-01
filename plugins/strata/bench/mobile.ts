// Opt in from the repository root. The test runner owns the disposable browser process, not a CI timing gate.
// timeout 60 taskset -c 4-7 node --import @earendil-works/pi-roam/v1/testing/register --test plugins/strata/bench/mobile.ts
import assert from "node:assert/strict";
import { countTraffic, phoneNetwork } from "./traffic.ts";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { Browser, PHONE, within } from "@earendil-works/pi-roam/v1/testing";
import { demo } from "../checkout.ts";
import { capturePage } from "./capture-page.ts";

const session = capturePage(PHONE, demo());
const profile = { offline: false, ...phoneNetwork };

// Navigation-relative times, even when the board paints before the driver sees document load. Record the
// first usable plot independently of the optional Wasm engine. The other two panels can be below the fold.
const observe = `{
	performance.setResourceTimingBufferSize(1000);
	const seen = new Set();
	function mark(name) {
		if (seen.has(name)) return;
		seen.add(name);
		performance.mark(name);
		requestAnimationFrame(() => requestAnimationFrame(() => performance.mark(name + '-frame')));
	}
	const observer = new MutationObserver(() => {
		const plot = document.querySelector('[data-strata-plot]');
		if (!plot?.checkVisibility() || plot.querySelectorAll('svg path[d]:not([d=""])').length !== 2) return;
		mark('first-plot');
		if (document.querySelectorAll('[data-strata-span]').length !== 2 ||
			document.querySelectorAll('[data-strata-log]').length !== 3) return;
		mark('all-panels');
		if (!document.querySelector('[data-strata-engine="blood"]')) return;
		mark('blood-ready');
		observer.disconnect();
	});
	observer.observe(document, {childList:true, subtree:true, attributes:true, attributeFilter:['d','data-strata-engine']});
}`;

it("measures a cold synthetic capture over a constrained phone connection", async (t) => {
	const { page, address } = session();
	const { person, name } = page.as;
	const origin = `http://127.0.0.1:${page.server.port}`;
	assert.equal(page.origin, origin);
	assert.equal(new URL(address, origin).origin, origin);
	// The setup page already visited a sign-in endpoint. Never shape it. Start a fresh, blank context and
	// sign the test owner in at document creation so the capture is the very first request from this phone.
	const { token } = await page.server.host.root(
		async (ctx) => {
			const signIns = await ctx.get(SignIns, {});
			return signIns.issue(
				{ person, name, provider: "test", subject: person, label: "cold phone", kind: "browser" },
				ctx,
			);
		},
		within("issue a disposable phone sign-in", context),
	);
	const browser = await Browser.start();
	try {
		assert.notEqual(browser.context, page.browser.context);
		assert.equal(await browser.evaluate("location.href"), "about:blank");
		await browser.size(PHONE);
		await browser.call("Page.addScriptToEvaluateOnNewDocument", {
			source: `if (top === self && location.origin === ${JSON.stringify(origin)}) {
				localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(token)});
				${observe}
			}`,
		});
		await browser.call("Network.enable");
		await browser.call("Network.setCacheDisabled", { cacheDisabled: true });
		await browser.call("Network.setBypassServiceWorker", { bypass: true });
		await browser.call("Network.emulateNetworkConditions", profile);
		const traffic = countTraffic();
		try {
			await browser.open(origin + address);
			await browser.wait("performance.getEntriesByName('blood-ready-frame').length");
			const tcpBytes = traffic.read(page.server.port);
			const heap = await browser.call("Runtime.getHeapUsage");
			const metrics = await browser.evaluate<{ shell: number; wasm: number; plugins: number }>(`(() => {
				const resources = performance.getEntriesByType('resource');
				const nav = performance.getEntriesByType('navigation')[0];
				const sum = match => resources.filter(r => match.test(r.name)).reduce((s,r) => s + r.encodedBodySize, 0);
				const wasm = sum(/\\.wasm$/);
				return {
					ms: Object.fromEntries(performance.getEntriesByType('mark')
						.filter(m => /^(first-plot|all-panels|blood-ready)(-frame)?$/.test(m.name))
						.map(m => [m.name, m.startTime])),
					width: innerWidth, height: innerHeight, touch: navigator.maxTouchPoints,
					document: nav.encodedBodySize, shell: sum(/./) - wasm, plugins: sum(/\\/web\\/plugins\\./), wasm,
					transferEstimate: resources.reduce((s,r) => s + r.transferSize, nav.transferSize)
				};
			})()`);
			t.diagnostic(JSON.stringify({ profile, metrics, tcpBytes, heap }));
			assert.ok(metrics.plugins > 0 && metrics.wasm > 0);
			assert.ok(tcpBytes.down >= metrics.shell + metrics.wasm);
		} finally {
			traffic.close();
		}
		assert.deepEqual(await browser.leave(), []);
		assert.deepEqual(browser.errors, []);
		assert.deepEqual(page.server.errors, []);
	} finally {
		await browser.close();
	}
});
