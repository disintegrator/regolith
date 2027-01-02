// An actual session worker and a signed-in page in a disposable Pi. No running installation or model is needed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, it } from "node:test";
import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import {
	builtInPlugin,
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { getThingWith, makeAsAgents } from "@earendil-works/pi-roam/v1/worker/harness";
import { pluginRepository } from "../../../shared/testing.ts";
import { demo } from "../checkout.ts";
import { BoardKind, BoardView } from "../contract.ts";
import { mean, peak, rankedCapture } from "./ranking-samples.ts";

let page: OpenedPage;
let agent: TestHarness;
const folder = await pluginRepository("strata");
before(async () => {
	page = await openPage(
		{
			plugins: [folder, TEST_MODEL_PROVIDER],
			viewport: DESKTOP,
			as: owner,
			// No other plugin should be giving this page permission to compile Wasm.
			leaveOut: ["terminals"],
			serviceWorker: "Verify the Pi asset cache across separate documents",
		},
		context,
	);
	agent = await testHarness(page.server, { plugins: [folder, builtInPlugin("mentions")] }, context);
});
after(async () => {
	try {
		await agent?.close(context);
	} finally {
		await page?.close(context);
	}
});

const wasmEntries = `performance.getEntriesByType('resource').filter(r => /\\/strata-[^/]+\\.wasm$/.test(r.name))`;
const blood = `[data-strata-engine="blood"]`;
const visible = (selector: string) =>
	`document.querySelector(${JSON.stringify(selector)})?.checkVisibility({visibilityProperty:true,opacityProperty:true})`;

it("keeps only the content-named engine in Pi's cache and reopens the original agent evidence after a correction", async (test) => {
	const { browser } = page;
	await page.open("/");
	await browser.wait("navigator.serviceWorker.controller !== null");
	assert.equal(await browser.evaluate(`${wasmEntries}.length`), 0, "No board, no engine download");
	const { board, capture, anchor } = await agent.host.root(
		async (ctx) => {
			const here = await ctx.get(Workspace, { workspace: agent.workspace });
			const board = await makeAsAgents(
				here,
				undefined,
				BoardKind,
				{ name: "Checkout", input: { publication: demo() } },
				ctx,
			);
			const ref = await getThingWith(BoardKind, board, "edit", ctx);
			const capture = ref.manifest.value.latest!;
			const anchor = (await ref.review({ capture }, ctx))!.anchors[1];
			assert.deepEqual(anchor.author, { kind: "agent", session: agent.session });
			return { board, capture, anchor: anchor.id };
		},
		within("the worker's board", context),
	);
	const address = (piece: string) => `/at/w/${agent.workspace}/t/${board}/-/${piece}?view=${BoardView}`;
	const evidence = `capture/${capture}/anchor/${anchor}`;
	await page.open(address(evidence));
	assert.deepEqual(page.server.errors, []);
	await browser.wait(visible(`${blood}[data-strata-capture="${capture}"]`));
	const asset = await browser.evaluate<string>(`${wasmEntries}.at(-1)?.name`);
	assert.ok(asset, "lazy Wasm asset in the page resource timings");
	assert.match(new URL(asset).pathname, /^\/_chord\/web\/assets\/strata-[\w-]+\.wasm$/);
	const cached = await browser.evaluate<{
		mime: string;
		policy: string;
		bytes: number[];
		encoded: string;
	}>(`(async () => {
		const response = await caches.match(${JSON.stringify(asset)});
		if (!response) return null;
		return {
			mime:response.headers.get('Content-Type'), policy:response.headers.get('Cache-Control'),
			encoded:response.headers.get('Content-Length'), bytes:Array.from(new Uint8Array(await response.arrayBuffer()))
		};
	})()`);
	assert.ok(cached, "Pi's service worker kept the Wasm response");
	assert.equal(cached.mime, "application/wasm");
	assert.match(cached.policy, /private, max-age=31536000, immutable/);
	assert.deepEqual(Buffer.from(cached.bytes), await readFile(new URL("../blood/strata.wasm", import.meta.url)));

	const question = "How much was spent waiting?";
	const answer = "The two waits total 1.8 s.";
	await browser.type("textarea[data-strata-comment]", question);
	await browser.click("button[data-strata-post]");
	await browser.wait(visible("[data-strata-thread]"));
	const thread = await browser.evaluate<string>("document.querySelector('[data-strata-thread]').dataset.strataThread");
	const article = `[data-strata-thread="${thread}"]`;
	const answered = `document.querySelector('${article}')?.innerText.includes(${JSON.stringify(answer)})`;
	const fresh = await agent.host.root(
		async (ctx) => {
			const ref = await getThingWith(BoardKind, board, "edit", ctx);
			const review = await ref.review({ capture }, ctx);
			const first = review!.threads.find((item) => item.id === thread)!;
			assert.equal(first.anchor, anchor);
			assert.equal(first.comments[0].text, question);
			assert.equal(first.comments[0].author.kind, "person");
			const reply = { capture, thread, text: answer, citations: [anchor], request: "answer" };
			const id = await ref.reply(reply, ctx);
			assert.deepEqual(await ref.reply(reply, ctx), id);
			await browser.wait(answered);
			const { definition } = ref.manifest.value;
			const revision = await ref.revise(
				{ base: 1, definition: { ...definition, panels: definition.panels.toReversed() } },
				ctx,
			);
			return (await ref.rerun({ base: revision.revision }, ctx)).id;
		},
		within("replying, rearranging and explicitly re-running", context),
	);
	await page.open(address(`capture/${fresh}`));
	await browser.wait(visible(`${blood} [data-strata-log="late"]`));
	assert.equal(await browser.evaluate("document.querySelector('[data-strata-panel]').dataset.strataPanel"), "logs");

	// A new document, not just a React re-render. The service worker serves the identical asset. Reading a
	// discussion after a re-run must restore the original values, layout and selected records, never the new log.
	await page.open(address(`${evidence}/thread/${thread}`));
	await browser.wait(`${visible(`${blood} ${article}`)} && ${answered}`);
	const warm = await browser.evaluate<{ name: string; transferSize: number }>(`${wasmEntries}.at(-1)?.toJSON()`);
	assert.equal(warm.name, asset);
	assert.equal(warm.transferSize, 0);
	test.diagnostic(
		`Pi cached ${cached.bytes.length} Wasm bytes (${cached.encoded} encoded); warm transfer ${warm.transferSize} B`,
	);
	assert.equal(await browser.evaluate("document.querySelector('[data-strata-panel]').dataset.strataPanel"), "trend");
	assert.equal(await browser.evaluate(`document.querySelector('[data-strata-log="late"]')`), null);
	assert.equal(
		await browser.evaluate(`document.querySelectorAll('[data-strata-log][aria-pressed="true"]').length`),
		2,
	);
	assert.equal(await browser.evaluate(`document.querySelector('[data-strata-span="payment"]').ariaPressed`), "true");
	assert.deepEqual(await browser.leave(), []);
	assert.deepEqual(page.server.errors, []);
	assert.deepEqual(agent.errors, []);
});

// The component harness serves assets cross-origin. Exercise the actual same-origin
// Wasm loader here, with the same synthetic columns as the component's fallback path.
it("ranks large supplied series in the shipped Blood-backed evidence view", async () => {
	const { browser } = page;
	const { board, capture } = await agent.host.root(
		async (ctx) => {
			const here = await ctx.get(Workspace, { workspace: agent.workspace });
			const board = await makeAsAgents(
				here,
				undefined,
				BoardKind,
				{ name: "Local samples", input: { publication: rankedCapture() } },
				ctx,
			);
			const ref = await getThingWith(BoardKind, board, "read", ctx);
			return { board, capture: ref.manifest.value.latest! };
		},
		within("publishing synthetic series", context),
	);
	await page.open(`/at/w/${agent.workspace}/t/${board}/-/capture/${capture}?view=${BoardView}`);
	await browser.wait(visible(`${blood} [data-strata-plot]`));
	await browser.click(`${blood} details[data-strata-display] summary`);
	const order = `Array.from(document.querySelectorAll('${blood} button[data-strata-series]'), node=>node.dataset.strataSeries)`;
	for (const [mode, expected] of [
		["peak", peak],
		["mean", mean],
	] as const) {
		await browser.evaluate(
			`(() => {const choice=document.querySelector('${blood} details[data-strata-display] select'); choice.value='${mode}';choice.dispatchEvent(new Event('change',{bubbles:true}));})()`,
		);
		await browser.wait(
			`document.querySelector('${blood} button[data-strata-series]')?.dataset.strataSeries === '${expected[0]}'`,
		);
		assert.deepEqual(await browser.evaluate(order), expected);
	}
	assert.deepEqual(await browser.leave(), []);
	assert.deepEqual(page.server.errors, []);
	assert.deepEqual(agent.errors, []);
});
