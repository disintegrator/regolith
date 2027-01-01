// Opt-in: identical Blood kernel on the real Pi page and in a same-origin dedicated worker.
// Only the disposable server has this route. No blob URLs, policy overrides or external resources.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { after, before, it } from "node:test";
import { BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { Browser, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";

const folder = await pluginRepository("strata");
const path = "/x/regolith.strata/benchmark.mjs";
const core = stripTypeScriptTypes(await readFile(new URL("../engine-core.ts", import.meta.url), "utf8"));
const wasm = await readFile(new URL("../blood/strata.wasm", import.meta.url));
const moduleBytes = Buffer.from(`${core}
if (typeof document === "undefined") {
	let engine, times, values;
	onmessage = async ({data}) => {
		try {
			if (data.wasm) {
				engine = await bloodEngine(data.wasm);
				times = data.times;
				values = data.values;
			}
			const indices = engine.extrema(times, values, 0, times.length, data.width);
			postMessage({indices, kind: engine.kind}, [indices.buffer]);
		} catch (error) { postMessage({error:String(error)}); }
	};
}`);
const asset = defineFacet((_host, self) => {
	self.contribute(Http, {
		routes: {
			[`GET ${path}`]: {
				public: true,
				handler: async () => ({
					kind: "bytes",
					mime: "text/javascript",
					size: moduleBytes.length,
					read: async (offset, length) => moduleBytes.subarray(offset, offset + length),
				}),
			},
		},
	});
});
let server: TestServer;
let browser: Browser;
before(async () => {
	server = await testServer(
		{ plugins: [folder], leaveOut: ["terminals"], facets: [{ name: "benchmark", facet: asset }] },
		context,
	);
	browser = await Browser.start();
	await browser.open(`http://127.0.0.1:${server.port}/`);
});
after(async () => {
	try {
		await browser?.close();
	} finally {
		await server?.close(context);
	}
});

it("checks worker and inline extrema for equality and reports warm per-call cost", async (test) => {
	const policy = await browser.evaluate<string>(`fetch('/').then(r => r.headers.get('content-security-policy'))`);
	assert.match(policy, /worker-src 'self'/);
	assert.match(policy, /'wasm-unsafe-eval'/);
	// Run the inline branch as part of the benchmark, with the same source as the worker.
	const result = await browser.evaluate(`(async () => {
		const path = ${JSON.stringify(path)};
		${core.replace(/^export /gm, "")}
		const wasm = new Uint8Array([${wasm.join(",")}]).buffer;
		const times = Float64Array.from({length:4096}, (_,i)=>i);
		const values = times.map(i=> i%109===0 ? NaN : (i*79)%401);
		const start = performance.now();
		const inline = await bloodEngine(wasm);
		const run = width => inline.extrema(times,values,0,times.length,width);
		const expected = run(480);
		const mounted = performance.now();
		const worker = new Worker(path,{type:"module"});
		const request = data => new Promise((resolve,reject)=>{
			worker.onerror = event => reject(new Error(event.message || "Worker load failed"));
			worker.onmessage = ({data}) => data.kind === "blood" ? resolve(data.indices) : reject(new Error(data.error || "Worker fallback"));
			worker.postMessage(data);
		});
		const same = (a,b) => {
			if (inline.kind !== "blood" || a.length !== b.length || !a.every((v,i)=>v===b[i])) throw new Error("Kernel mismatch");
		};
		try {
			const first = await request({wasm,times,values,width:480});
			const ready = performance.now();
			same(expected,first);
			const calls = 64;
			const width = i => 400+i;
			const t0 = performance.now();
			const direct = Array.from({length:calls}, (_,i)=>run(width(i)));
			const t1 = performance.now();
			const via = [];
			for(let i=0;i<calls;i++) via.push(await request({width:width(i)}));
			const t2 = performance.now();
			direct.forEach((a,i)=>same(a,via[i]));
			return {samples:times.length,calls,inlineFirstMs:mounted-start,workerFirstMs:ready-mounted,
				inlineMeanMs:(t1-t0)/calls,workerRoundTripMeanMs:(t2-t1)/calls};
		} finally { worker.terminate(); }
	})()`);
	test.diagnostic(JSON.stringify(result));
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(server.errors, []);
});
