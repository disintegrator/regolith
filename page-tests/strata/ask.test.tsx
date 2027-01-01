// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { Mentions } from "@earendil-works/pi-roam/v1/mentions";
import { SessionWorkspace, AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import { demo, checkout } from "../../plugins/strata/checkout.ts";
import facet from "../../plugins/strata/web.tsx";

async function open(mode: "draft" | "existing" | "refresh" | "viewer" = "draft") {
	const page = await componentPage({ facets: [{ name: "regolith.strata", facet }], as: "owner" });
	const by = { kind: "person", person: page.person } as const;
	const workspace = page.team;
	const session = sessionOf(
		await page.things.makeWorkspace({
			kind: SessionWorkspace.name,
			workspace,
			name: "Question desk",
			input: { model: null, location: null },
			by,
		}),
	);
	const publication = demo();
	publication.frames = checkout(publication.definition, false);
	delete publication.definition.binding;
	const thing = await page.things.make({
		workspace,
		kind: BoardKind.name,
		by,
		name: "Synthetic",
		input: mode === "refresh" ? { publication } : {},
	});
	const set = async (role: "editor" | "viewer" | "none") =>
		page.things.setRole({
			workspace,
			thing,
			party: { kind: "agent", session },
			role,
			source: { kind: "manual" },
			by,
		});
	await set(mode === "viewer" ? "viewer" : "editor");
	// The board comes down from Team. A role on the board at its home alone does not limit the agent's
	// inherited grant in its own session. Make both paths read-only for the viewer case.
	if (mode === "viewer")
		await page.things.setRole({
			workspace: session,
			party: { kind: "agent", session },
			role: "viewer",
			source: { kind: "manual" },
			by: { kind: "manual" },
		});
	// A server-only preview must be usable even if both worker holds would fail. Refuse before the first
	// render (already held objects live for a while) and through confirmation, up to the actual Send click.
	for (const type of [Mentions, AgentConversation])
		page.calls.refuseHolds(type, "Worker must not start during preview");
	page.show(thing, BoardView);
	const button = async (name: string) => page.user.click(await page.screen.findByRole("button", { name }));
	await button("Open evidence 1");
	const field = await waitFor(() => {
		const area = document.querySelector<HTMLTextAreaElement>("[data-strata-comment]");
		assert.ok(area);
		return area;
	});
	await page.user.type(field, "Private detail");
	if (mode === "existing") {
		await page.user.click(document.querySelector<HTMLElement>("[data-strata-post]")!);
		const existingAsk = await waitFor(() => {
			const ask = document.querySelector<HTMLElement>("[data-strata-thread] [data-strata-ask]");
			assert.ok(ask);
			return ask;
		});
		await page.user.click(existingAsk);
	} else await button("Ask agent");
	await page.user.click(await page.screen.findByText("Choose a session"));
	await page.user.click(await page.screen.findByText(/Question desk/));
	if (mode === "refresh") {
		await page.user.click(await page.screen.findByText("Request an updated snapshot"));
		await page.screen.findByText(/Please help refresh this supplied snapshot/);
	}
	const send = await page.screen.findByRole("button", { name: "Send request" });
	assert.ok(send.hasAttribute("disabled") || send.getAttribute("aria-disabled") === "true");
	await page.screen.findByText(/@Strata question/);
	await page.screen.findByText(
		/No link, mention or question grants permission. Ask for and obtain explicit consent before any external source access/,
	);
	await page.screen.findByText(/Main conversation in .*Question desk/);
	await page.screen.findByText(/A selection is not a privacy boundary/);
	assert.ok(!page.calls.log.some((c) => ["ask", "submit"].includes(c.method)));
	await page.user.click(await page.screen.findByText("I checked the session, audience and evidence."));
	await page.loaded();
	assert.ok(!page.calls.log.some((c) => c.contract === Mentions.name || c.contract === AgentConversation.name));
	for (const type of [Mentions, AgentConversation]) page.calls.refuseHolds(type, null);
	return { page, set, field, send, button };
}

for (const role of ["viewer", "none"] as const) {
	it(
		role === "viewer"
			? "keeps the draft private when the recipient can read but not discuss"
			: "keeps the draft private when a recipient loses read access after confirmation",
		async () => {
			const { page, set, field, send } = await open(role === "viewer" ? "viewer" : "draft");
			if (role === "none") await set("none");
			await page.user.click(send);
			await waitFor(() => assert.ok(page.calls.log.some((c) => c.method === "check")));
			await page.loaded();
			assert.ok(!page.calls.log.some((c) => ["comment", "ask", "submit"].includes(c.method)));
			await page.screen.findByText(/No prompt was sent/);
			assert.equal(field.value, "Private detail");
		},
	);
}

it("refuses a send before contacting a worker if the retry ID cannot be persisted", async () => {
	const { page, field, send } = await open();
	const setItem = Storage.prototype.setItem;
	try {
		Storage.prototype.setItem = function (key, value) {
			if (key.includes("regolith.strata.pending-ask")) throw new DOMException("Storage denied", "SecurityError");
			return setItem.call(this, key, value);
		};
		await page.user.click(send);
		await page.screen.findByText(/Can’t save the retry ID/);
		assert.equal(field.value, "Private detail");
		assert.ok(!page.calls.log.some((c) => ["check", "comment", "ask", "submit"].includes(c.method)));
	} finally {
		Storage.prototype.setItem = setItem;
	}
});

it("previews and retries a native delivery with stable IDs and no raw evidence in the transcript", async () => {
	const { page, send, button, field } = await open("refresh");
	const first = page.calls.hold(AgentConversation, "submit");
	await page.user.click(send);
	await page.screen.findByText("Sending request…");
	await waitFor(() => assert.equal(page.calls.log.filter((c) => c.method === "submit").length, 1));
	assert.ok(send.hasAttribute("disabled") || send.getAttribute("aria-disabled") === "true");
	first.refuse(new Error("Offline"));
	await page.screen.findByText(/Delivery not confirmed/);
	assert.equal(field.value, "Private detail");
	// Dismiss and re-open. Restoring an opaque request ID never restores the person's confirmation.
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!page.screen.queryByText(/Delivery not confirmed/)));
	await page.user.click(document.querySelector<HTMLElement>('[data-strata-ask=""]')!);
	await page.user.click(await page.screen.findByText("Choose a session"));
	await page.user.click(await page.screen.findByText(/Question desk/));
	// The saved refresh ID does not apply to the default answer-only request.
	await page.screen.findByRole("button", { name: "Send request" });
	await page.user.click(await page.screen.findByText("Request an updated snapshot"));
	const retry = await page.screen.findByRole("button", { name: "Retry same request" });
	assert.ok(retry.hasAttribute("disabled") || retry.getAttribute("aria-disabled") === "true");
	assert.equal(page.calls.log.filter((c) => c.method === "submit").length, 1);
	await page.user.click(await page.screen.findByText("I checked the session, audience and evidence."));
	page.calls.refuse(AgentConversation, "submit", new Error("Still offline"));
	await button("Retry same request");
	await page.screen.findByText(/Still offline/);
	const deliveries = page.calls.log.filter((c) => c.method === "submit");
	assert.equal(deliveries.length, 2);
	assert.deepEqual(deliveries[0].args, deliveries[1].args);
	const asks = page.calls.log.filter((c) => c.method === "ask");
	assert.equal(asks.length, 2);
	assert.deepEqual(asks[0].args, asks[1].args);
	const message = JSON.stringify(deliveries[0].args);
	assert.match(message, /Strata question/);
	assert.match(message, /Please help refresh this supplied snapshot/);
	assert.match(
		message,
		/publication requires separate explicit approval for the exact data, destination and audience/,
	);
	assert.match(message, /obtain explicit consent before any external source access/);
	assert.doesNotMatch(message, /Private detail|Payment|Checkout/);
});

it("targets an existing comment without posting it again and removes Ask when resolved", async () => {
	const { page, send } = await open("existing");
	const original = document.querySelector<HTMLElement>("[data-strata-comment-id]")!.dataset["strataCommentId"];
	assert.ok(original);
	page.calls.refuse(AgentConversation, "submit", new Error("No delivery"));
	await page.user.click(send);
	await page.screen.findByText(/Delivery not confirmed/);
	const requests = page.calls.log.filter((c) => c.method === "ask");
	assert.equal(requests.length, 1);
	assert.ok(JSON.stringify(requests[0].args).includes(original));
	assert.equal(page.calls.log.filter((c) => c.method === "comment").length, 1);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!page.screen.queryByText(/Delivery not confirmed/)));
	await page.user.click(document.querySelector<HTMLElement>("[data-strata-resolve]")!);
	await page.screen.findByRole("button", { name: "Reopen" });
	assert.ok(!document.querySelector("[data-strata-thread] [data-strata-ask]"));
});

it("does not reuse a draft invitation or its confirmation for another recipient", async () => {
	const { page, send } = await open();
	page.calls.refuse(AgentConversation, "submit", new Error("Unconfirmed delivery"));
	await page.user.click(send);
	await page.screen.findByText(/Delivery not confirmed/);
	const second = await page.things.makeWorkspace({
		workspace: page.team,
		kind: SessionWorkspace.name,
		name: "Another recipient",
		by: { kind: "person", person: page.person },
		input: { model: null, location: null },
	});
	await page.user.click(document.querySelector<HTMLElement>("[data-strata-ask-destination]")!);
	await page.user.click(await page.screen.findByText(/Another recipient/));
	const next = await page.screen.findByRole("button", { name: "Send request" });
	assert.ok(next.hasAttribute("disabled") || next.getAttribute("aria-disabled") === "true");
	await page.user.click(await page.screen.findByText("I checked the session, audience and evidence."));
	page.calls.refuse(AgentConversation, "submit", new Error("Second failure"));
	await page.user.click(next);
	await page.screen.findByText(/Second failure/);
	const asks = page.calls.log
		.filter((c) => c.method === "ask")
		.map((c) => c.args[0] as { request: string; thread: string; session: string });
	assert.equal(asks.length, 2);
	assert.equal(asks[0].thread, asks[1].thread);
	assert.equal(asks[1].session, second);
	assert.notEqual(asks[0].request, asks[1].request);
});
