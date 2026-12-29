// roam-test: server page-tests/channels/server.ts
// The buttons under an answer, drawn by themselves: what a press asks and sends, what becomes of a button, and who may.
import assert from "node:assert/strict";
import { it } from "node:test";
import { type EpochMs, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import type { Action, RunCard } from "../../plugins/channels/contract.ts";
import { OfferedActions, type Press } from "../../plugins/channels/offered-actions.tsx";
import facet from "../../plugins/channels/web.tsx";

const FACETS = [{ name: "regolith.channels", facet }];
const TEXT = "Merge it.\nThen *delete* the branch, @Anna.";

const actionOf = (id: string, action: Partial<Action> = {}): Action => ({
	n: 4,
	id,
	label: `Do ${id}`,
	text: TEXT,
	handle: null,
	state: "open",
	usedBy: null,
	...action,
});
const REVIEWER = { handle: "h2", name: "reviewer" };

async function sessionIn(page: ComponentPage): Promise<SessionId> {
	const input = { kind: SessionWorkspace.name, workspace: page.team, name: "Label filter", input: {} };
	return sessionOf(await page.things.makeWorkspace({ ...input, by: { kind: "manual" } }));
}

function show(
	page: ComponentPage,
	session: SessionId,
	actions: readonly Action[],
	press: Press | undefined,
	stands: Partial<RunCard> = {},
) {
	const run: RunCard = {
		root: 1,
		session,
		handle: { handle: "h1", name: "builder" },
		startedWith: 1,
		startedBy: { person: page.person, name: "Anna" },
		standing: "settled",
		since: 0 as EpochMs,
		reason: "",
		questions: 0,
		wakesAt: null,
		waiting: false,
		declared: { running: "", waitingFor: "" },
		...stands,
	};
	page.render(<OfferedActions actions={actions} press={press} run={run} workspace={page.team} />);
}

const button = (page: ComponentPage, name: string) => page.screen.findByRole("button", { name });
/** The button once it can be pressed: what the reader may do is asked first. */
const enabled = (page: ComponentPage, name: string) =>
	waitFor(() => {
		const found = page.screen.getByRole("button", { name });
		assert.equal(found.matches(":disabled, [data-disabled]"), false);
		return found;
	});
const question = () => document.querySelector("[data-action-question]");

it("asks with every word that goes out, sends once, and says who pressed it", async () => {
	const page = await componentPage({ facets: FACETS });
	const session = await sessionIn(page);
	const pressed: [number, string][] = [];
	const press: Press = async (n, action) => void pressed.push([n, action]);
	show(page, session, [actionOf("1"), actionOf("2", { handle: REVIEWER })], press);
	await page.user.click(await enabled(page, "Do 1"));
	await page.screen.findByText("Send this to @builder's session?");
	assert.equal(document.querySelector("[data-action-words]")!.textContent, TEXT, "as it was written, no Markdown");
	assert.deepEqual(pressed, [], "not before it is confirmed");
	await page.user.click(await button(page, "Cancel"));
	await waitFor(() => assert.ok(question() === null));
	await waitFor(() => assert.equal(document.activeElement?.textContent, "Do 1"));
	await page.user.keyboard("{Enter}");
	await page.screen.findByText("Send this to @builder's session?");
	await page.user.click(await button(page, "Send"));
	await waitFor(() => assert.ok(question() === null));
	assert.deepEqual(pressed, [[4, "1"]]);
	show(
		page,
		session,
		[actionOf("1", { state: "used", usedBy: { person: page.person, name: "Anna" } }), actionOf("2")],
		press,
	);
	await page.screen.findByText("Anna pressed this");
	assert.ok((await button(page, "Do 1")).matches(":disabled, [data-disabled]"));
	// The focus stays with it, although a used button takes none.
	await waitFor(() => assert.equal(document.activeElement, document.querySelector('[data-action="1"]')));
});

it("says why a press was refused, also when the button changed meanwhile", async () => {
	const page = await componentPage({ facets: FACETS });
	const session = await sessionIn(page);
	const press: Press = async () => {
		throw new Error("Mia already pressed this.");
	};
	show(page, session, [actionOf("1", { handle: REVIEWER })], press);
	await page.user.click(await enabled(page, "Do 1"));
	await page.screen.findByText("Start new work with @reviewer?");
	await page.user.click(await button(page, "Start"));
	await page.screen.findByText("Mia already pressed this.");
	show(page, session, [actionOf("1", { handle: REVIEWER, state: "expired" })], press);
	await page.screen.findByText("What wasn't pressed has expired: the work went on.");
	await page.screen.findByText("Mia already pressed this.");
});

it("lets nobody press what would be refused for want of a right, and says so", async () => {
	const page = await componentPage({ as: "participant", facets: FACETS });
	const session = await sessionIn(page);
	const actions = [actionOf("1"), actionOf("2", { handle: REVIEWER })];
	const press: Press = async () => {};
	show(page, session, actions, press);
	await enabled(page, "Do 1");
	await page.screen.findByText("You need more rights here to press these.");
	assert.ok((await button(page, "Do 2")).matches(":disabled, [data-disabled]"), "a Participant starts no work");
	await page.setRole("editor");
	await enabled(page, "Do 2");
	assert.ok(page.screen.queryByText("You need more rights here to press these.") === null);
	show(page, session, actions, press, { standing: "stopped", reason: "archived" });
	await page.screen.findByText("The session takes no more replies.");
	show(page, session, actions, undefined);
	await page.screen.findByText("You need more rights here to press these.");
	assert.ok((await button(page, "Do 1")).matches(":disabled, [data-disabled]"));
});
