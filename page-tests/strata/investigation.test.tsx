// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { agentTool, BACKGROUND_CONTEXT, epochOf, sessionOf } from "@earendil-works/pi-roam/v1";
import { Mentions } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { type ItemCall, ToolCards } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { BoardKind } from "../../plugins/strata/contract.ts";
import { investigation } from "../../plugins/strata/investigation.ts";
import facet from "../../plugins/strata/web.tsx";

const remarks = [
	"Burst inside the second bucket",
	"Queue warning at the peak",
	"Slow handoff in the same trace. The buffer reached its peak while another request was waiting for the transfer to finish.",
];
const snapshot = () =>
	investigation({
		name: "Flow study",
		from: epochOf(60_000),
		to: epochOf(64_000),
		stepMs: 1000,
		series: [
			{ id: "payload", label: "Payload", unit: "bytes", values: [100, 41_250_032_894, null, 300] },
			{ id: "arrivals", label: "Arrivals", unit: "count", values: [2, 32, 5, 8] },
		],
		logs: [
			{
				id: "other",
				at: epochOf(61_250),
				service: "fixture",
				traceId: "other",
				severity: "info",
				message: "Unrelated record",
			},
			{
				id: "burst",
				at: epochOf(61_830),
				service: "fixture",
				traceId: "local",
				severity: "warn",
				message: "Buffer filling",
			},
			{
				id: "tail",
				at: epochOf(63_100),
				service: "fixture",
				traceId: "local",
				severity: "info",
				message: "Later in the trace",
			},
		],
		spans: [
			{ id: "handoff", traceId: "local", start: epochOf(61_200), durationMs: 650, status: "ok", name: "Transfer" },
		],
		notes: [
			{ at: epochOf(61_820), to: epochOf(61_920), series: "payload", text: remarks[0] },
			{ row: "burst", text: remarks[1] },
			{ span: "handoff", text: remarks[2] },
		],
	});

async function desk() {
	const page = await componentPage({
		facets: [{ name: "regolith.strata", facet }],
		as: "owner",
		viewport: { width: 360, height: 800, phone: true },
	});
	const session = sessionOf(
		await page.things.makeWorkspace({
			workspace: page.team,
			kind: SessionWorkspace.name,
			name: "Local study",
			input: { model: null, location: null },
			by: { kind: "person", person: page.person },
		}),
	);
	for (const type of [Mentions, AgentConversation])
		page.calls.refuseHolds(type, "Reading a card must not start a worker");
	const name = agentTool(BoardKind.name, "investigation");
	const investigationCard = (await page.host.registry(ToolCards, BACKGROUND_CONTEXT)).value.get(name)?.value.card;
	assert.ok(investigationCard, "investigation card registered with transcript");
	assert.equal(investigationCard.standalone, true);
	const Item = investigationCard.item;
	assert.ok(Item);
	const render = (result: Partial<ItemCall>) => {
		page.render(
			<Item
				call={{
					name,
					session,
					args: { kind: "cut", text: "Private input" },
					status: "done",
					...result,
				}}
			/>,
		);
	};
	return { page, session, render };
}

async function fixture() {
	const { page, session, render } = await desk();
	const board = await page.things.make({
		workspace: page.team,
		kind: BoardKind.name,
		name: "Flow study",
		input: { publication: snapshot() },
		by: { kind: "agent", session },
	});
	const { capture, anchors, expiresAt } = await page.host.root(async (ctx) => {
		const ref = await ctx.get(BoardKind.contract, { workspace: session, thing: board });
		const capture = ref.manifest!.value.latest;
		assert.ok(capture);
		const review = await ref.review!({ capture }, ctx);
		assert.ok(review);
		assert.ok(review.anchors.every((item) => item.author.kind === "agent"));
		const expiresAt = ref.manifest!.value.captures[0].expiresAt;
		assert.ok(expiresAt);
		return { capture, anchors: review.anchors, expiresAt };
	}, BACKGROUND_CONTEXT);
	const hide = () =>
		page.things.setSwitch({ workspace: session, item: { kind: "thing", thing: board }, shown: false });
	return { page, render, hide, subject: { board, capture }, anchors, expiresAt };
}

const sliders = () => document.querySelectorAll<HTMLElement>("[data-strata-investigation] [data-strata-plot]");
const notes = () => document.querySelectorAll<HTMLElement>("[data-strata-note]");
const link = (page: ComponentPage) => page.screen.getByRole<HTMLAnchorElement>("link", { name: "Open full evidence" });
const reads = (page: ComponentPage) => page.calls.log.filter((call) => call.method === "capture").length;
function privateGone() {
	assert.equal(sliders().length, 0);
	for (const text of [...remarks, "Private input", "Buffer filling", "Unrelated record", "Transfer", "41.3 GB"])
		assert.ok(!document.body.textContent!.includes(text), text);
}

it("renders the published agent card with linked metrics, remarks and exact log and span evidence", async () => {
	const { page, render, subject, anchors } = await fixture();
	render({ subject });
	await waitFor(() => assert.equal(sliders().length, 2, "metric arrays plotted"));
	assert.equal(notes().length, remarks.length);
	const card = document.querySelector<HTMLElement>("[data-strata-investigation]");
	assert.ok(card);
	assert.ok(card.scrollWidth <= card.clientWidth, "no horizontal card overflow");
	assert.ok(document.querySelector("[data-strata-log]")?.textContent?.includes("Buffer filling"));
	assert.ok(document.querySelector("[data-strata-span]")?.textContent?.includes("Transfer"));
	assert.ok(link(page).href.includes(`/capture/${subject.capture}`));
	for (const [i, text] of remarks.entries()) {
		const note = notes()[i];
		assert.equal(note.dataset.strataNote, anchors[i].id);
		assert.ok(note.textContent?.includes(text));
		assert.ok(note.scrollWidth <= note.clientWidth + 1, "note fits at narrow width");
		assert.ok(note.scrollHeight <= note.clientHeight + 1, "long note remains readable");
		if (i > 0) await page.user.click(note);
		await waitFor(() => assert.equal(note.getAttribute("aria-pressed"), "true"));
		assert.ok(link(page).href.includes(`/capture/${subject.capture}/anchor/${anchors[i].id}`));
		await waitFor(() => assert.match(sliders()[0].ariaValueText ?? "", /41\.3 GB/));
		assert.match(sliders()[1].ariaValueText ?? "", /32 count/);
	}
	sliders()[0].focus();
	await page.user.keyboard("{Home}{ArrowRight>2/}");
	await waitFor(() => assert.match(sliders()[0].ariaValueText ?? "", /No sample/));
	assert.match(sliders()[1].ariaValueText ?? "", /5 count/);
	assert.equal(document.querySelector("[data-strata-log],[data-strata-span]"), null);
	assert.ok(!link(page).href.includes("/anchor/"));
	// A pointer selects the entire bucket, not the narrower remark interval. A record selection follows only its own trace.
	const chart = sliders()[0];
	const bounds = chart.getBoundingClientRect();
	chart.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: bounds.left + 0.45 * bounds.width }));
	await waitFor(() => assert.equal(document.querySelectorAll("[data-strata-log]").length, 2));
	const span = document.querySelector<HTMLElement>('[data-strata-span="handoff"]');
	assert.ok(span);
	assert.ok(!document.querySelector('[data-strata-log="tail"]'));
	await page.user.click(span);
	assert.ok(document.querySelector('[data-strata-log="tail"]'));
	assert.ok(document.querySelector('[data-strata-log="burst"]'));
	assert.ok(!document.querySelector('[data-strata-log="other"]'));
	assert.equal(reads(page), 1);
	assert.ok(!page.calls.log.some(({ method }) => /poll|rerun|dashboard|refresh|supply|mcp|freeze/i.test(method)));
});

it("drops visible evidence and links as soon as the session loses its board", async () => {
	const { page, render, subject, hide } = await fixture();
	render({ details: subject });
	await waitFor(() => assert.equal(sliders().length, 2, "top-level card"));
	await hide();
	await waitFor(privateGone);
	assert.ok(!page.screen.queryByRole("link", { name: "Open full evidence" }));
});

it("does not reveal a late capture after access is lost", async () => {
	const { page, render, subject, hide } = await fixture();
	const pending = page.calls.holdAnswer(BoardKind, "capture");
	render({ subject });
	await pending.answered;
	try {
		await hide();
		await page.screen.findByText(/unavailable or has expired/);
	} finally {
		pending.release();
	}
	await page.loaded();
	privateGone();
});

it("does not recover missing evidence from a different capture or from tool input", async () => {
	const { page, render, subject } = await fixture();
	render({ args: { kind: "object", value: subject }, subject: { board: subject.board, capture: "missing" } });
	await page.screen.findByText(/unavailable or has expired/);
	privateGone();
	assert.equal(reads(page), 0);
});

it("renders an interactive, explicitly synthetic example without a board read or write", async () => {
	const { page, render } = await desk();
	render({ subject: { example: true } });
	await page.screen.findByText(/Synthetic example/);
	const plot = sliders()[0];
	assert.ok(plot);
	assert.ok(notes().length);
	plot.focus();
	await page.user.keyboard("{Home}");
	const first = plot.ariaValueText;
	await page.user.keyboard("{ArrowRight}");
	await waitFor(() => assert.notEqual(plot.ariaValueText, first));
	assert.ok(!page.screen.queryByRole("link", { name: "Open full evidence" }));
	page.setLanguage("de");
	await page.screen.findByText("Synthetisches Beispiel");
	assert.ok(
		!page.calls.log.some(({ method }) =>
			/capture|review|poll|make|publish|freeze|supply|dashboard|rerun/i.test(method),
		),
	);
});

it("keeps dry runs and unavailable subjects out of the evidence reader", async () => {
	const { page, render, subject } = await fixture();
	render({ subject: { preview: true }, args: { kind: "object", value: subject } });
	await page.screen.findByText("Snapshot checked. No evidence was published.");
	privateGone();
	render({
		subject: { unavailable: true },
		args: { kind: "object", value: subject },
		output: JSON.stringify(subject),
	});
	await page.screen.findByText("This investigation is unavailable.");
	privateGone();
	assert.equal(reads(page), 0);
});

it("rejects expired metadata before loading the snapshot or its annotations", async () => {
	const { page, render, subject, expiresAt } = await fixture();
	// Only the disposable browser clock advances. The server still has the capture.
	const now = Date.now;
	try {
		Date.now = () => expiresAt;
		render({ subject });
		await page.screen.findByText(/unavailable or has expired/);
		await page.loaded();
	} finally {
		Date.now = now;
	}
	privateGone();
	assert.ok(!page.calls.log.some(({ method }) => method === "capture" || method === "review"));
});
