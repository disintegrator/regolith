// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { demo } from "../../plugins/strata/checkout.ts";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import type { Publication, Span } from "../../plugins/strata/model.ts";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import facet from "../../plugins/strata/web.tsx";

const facets = [{ name: strataPlugin.name, facet }];
const find = (selector: string) =>
	waitFor(() => {
		const element = document.querySelector<HTMLElement>(selector);
		assert.ok(element, `waiting for ${selector}`);
		return element;
	});

function deepTrace(): Publication {
	const window = { from: epochOf(1000), to: epochOf(5000) };
	const spans: Span[] = Array.from({ length: 160 }, (_, i) => ({
		id: `s${i}`,
		name: i === 159 ? "Terminal operation" : `Step ${i}`,
		traceId: "trace",
		...(i && { parent: `s${i - 1}` }),
		start: epochOf(1000 + i),
		durationMs: 200 - i,
		status: "ok",
	}));
	spans.push(
		{ ...spans[0], id: "side", traceId: "other", name: "Other root", start: epochOf(2000) },
		{ ...spans[1], id: "child", traceId: "other", parent: "side", name: "Other child", start: epochOf(2001) },
	);
	return {
		definition: {
			scope: { service: "queue", region: "east", window, stepMs: 1000 },
			links: [],
			panels: [{ id: "tree", title: "Execution", kind: "waterfall", input: "spans" }],
		},
		frames: { version: "v1", coverage: window, truncated: false, spans, logs: [], events: [], series: [] },
	};
}

it("marks a deep keyboard search result on a phone and restores the exact leaf without reopening a folded sibling", async () => {
	const page = await componentPage({ facets, viewport: { width: 360, height: 720, phone: true } });
	page.show(await page.make(BoardKind, { name: "Trace", input: { publication: deepTrace() } }), BoardView);
	await page.user.click(await page.screen.findByRole("button", { name: "Collapse Other root" }));
	await page.user.type(await page.screen.findByPlaceholderText("Find spans by name, ID or status"), "Terminal");
	const jump = await page.screen.findByRole("button", { name: "Show match 1 of 1" });
	jump.focus();
	await page.user.keyboard("{Enter}");
	const leaf = '[data-strata-span="s159"][aria-pressed="true"]';
	await find(leaf);
	const mark = await find("[data-strata-mark]");
	assert.equal(mark.hasAttribute("disabled"), false);
	const lost = page.calls.holdAnswer(BoardKind, "mark");
	await page.user.click(mark);
	await lost.answered;
	lost.refuse(new Error("Lost mark receipt"));
	await page.screen.findByText(/Lost mark receipt/);
	await page.user.click(mark);
	await find("[data-strata-review]");
	const attempts = page.calls.log.filter((call) => call.method === "mark");
	assert.equal(attempts.length, 2);
	assert.deepEqual(attempts[0].args, attempts[1].args);
	assert.deepEqual((attempts[0].args[0] as { mark: { focus: unknown } }).mark.focus, {
		panel: "tree",
		selection: { span: "s159" },
		expanded: [],
	});
	assert.ok(document.querySelector(leaf));
	assert.ok(!document.querySelector('[data-strata-span="child"]'));
	assert.equal(document.querySelectorAll("[data-strata-marker]").length, 1);
});

it("reuses the exact preview request when the confirmation sheet reopens after a lost freeze receipt", async () => {
	const page = await componentPage({ facets });
	page.show(await page.make(BoardKind, { name: "Following", input: { template: demo().definition } }), BoardView);
	await page.user.click(await find('[data-strata-span="payment"]'));
	await page.user.click(await find("[data-strata-freeze]"));
	const confirm = await find("[data-strata-confirm]");
	const lost = page.calls.holdAnswer(BoardKind, "freeze");
	await page.user.click(confirm);
	await lost.answered;
	lost.refuse(new Error("Lost freeze receipt"));
	await page.screen.findByText(/Lost freeze receipt/);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!document.querySelector("[data-strata-confirm]")));
	await page.user.click(await find("[data-strata-freeze]"));
	await page.user.click(await find("[data-strata-confirm]"));
	await find("[data-strata-review]");
	const attempts = page.calls.log.filter((call) => call.method === "freeze");
	assert.equal(attempts.length, 2);
	assert.deepEqual(attempts[0].args, attempts[1].args);
	assert.equal(document.querySelectorAll("[data-strata-marker]").length, 1);
	assert.ok(document.querySelector('[data-strata-span="payment"][aria-pressed="true"]'));
});
