// roam-test: server page-tests/channels/server.ts
// The card of a thread's work, drawn by itself for runs as the server tells them: what it says for each standing, whom
// it offers another try, and what it keeps from who may not open the session.
import assert from "node:assert/strict";
import { it } from "node:test";
import { type EpochMs, type PersonId, sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import type { RunCard as Run } from "../../plugins/channels/contract.ts";
import facet from "../../plugins/channels/web.tsx";
import { RunCard } from "../../plugins/channels/run-card.tsx";

const FACETS = [{ name: "regolith.channels", facet }];
const HOUR = 3_600_000;

const runOf = (person: PersonId, run: Partial<Run> = {}): Run => ({
	root: 1,
	session: null,
	handle: { handle: "h", name: "builder" },
	startedWith: 1,
	startedBy: { person, name: "Anna" },
	standing: "working",
	since: 0 as EpochMs,
	reason: "",
	questions: 0,
	wakesAt: null,
	waiting: false,
	declared: { running: "", waitingFor: "" },
	...run,
});

let drawn = 0;
/** The card's words for `run`, a line for each. */
async function words(page: ComponentPage, run: Partial<Run>): Promise<readonly string[]> {
	const nth = String(++drawn);
	page.render(
		<div data-nth={nth}>
			<RunCard run={runOf(page.person, run)} />
		</div>,
	);
	await waitFor(() => assert.ok(document.querySelector(`[data-nth="${nth}"] [data-run]`) !== null));
	return [...document.querySelectorAll("[data-run] [role=status], [data-run] > p")].map((each) => each.textContent);
}

it("says where the work stands, and why", async () => {
	const page = await componentPage({ facets: FACETS });
	const soon = (Date.now() + 5000) as EpochMs;
	const later = (Date.now() + HOUR) as EpochMs;
	assert.deepEqual(await words(page, { standing: "starting" }), ["Starting"]);
	assert.deepEqual(await words(page, { questions: 2 }), ["Working", "2 open questions"]);
	assert.deepEqual(await words(page, { wakesAt: soon }), ["Working", "It will try again."]);
	assert.match((await words(page, { wakesAt: later })).join(), /^Working,It waits until \d\d:\d\d\.$/);
	assert.deepEqual(await words(page, { standing: "needs-you", questions: 1 }), ["Needs you", "1 open question"]);
	assert.deepEqual(await words(page, { standing: "settled" }), ["Settled"]);
	assert.deepEqual(await words(page, { standing: "failed", reason: "no_model" }), ["Failed", "No model available"]);
	assert.deepEqual(await words(page, { standing: "failed", reason: "something_new" }), [
		"Failed",
		"Its session says why.",
	]);
	assert.deepEqual(await words(page, { standing: "stopped", reason: "aborted", waiting: true }), [
		"Stopped",
		"One message is waiting. It goes with your next one.",
	]);
	assert.deepEqual(await words(page, { standing: "stopped", reason: "archived" }), [
		"Stopped",
		"The session is archived.",
	]);
	assert.deepEqual(await words(page, { standing: "could-not-start", reason: "interrupted" }), [
		"Couldn't start",
		"Pi stopped before it could start.",
	]);
	assert.deepEqual(await words(page, { standing: "gone" }), ["The session is gone"]);
});

it("says what still runs and what is waited for, as plain words, and when that was said", async () => {
	const page = await componentPage({ facets: FACETS });
	const declared = { running: "the *import*", waitingFor: "an answer from @reviewer" };
	const since = Date.now() as EpochMs;
	const lines = await words(page, { standing: "settled", since, declared });
	assert.deepEqual(lines.slice(0, 3), [
		"Settled",
		"Still running: the *import*",
		"Waiting for: an answer from @reviewer",
	]);
	assert.match(lines[3] ?? "", /^The agent said so: \d\d:\d\d$/);
	// The time is that of its settling: in any other standing it would be another one's.
	for (const standing of ["working", "needs-you", "stopped"] as const)
		assert.equal((await words(page, { standing, since, declared })).length, 1, standing);
});

it("reads a reason by its standing: a run cut off at work is not one that never started", async () => {
	const page = await componentPage({ facets: FACETS });
	assert.deepEqual(await words(page, { standing: "failed", reason: "interrupted" }), [
		"Failed",
		"Interrupted while the model answered",
	]);
	assert.deepEqual(await words(page, { standing: "failed", reason: "worker" }), [
		"Failed",
		"The session can't run: its process doesn't start.",
	]);
	assert.deepEqual(await words(page, { standing: "stopped", reason: "interrupted" }), ["Stopped"]);
	assert.deepEqual(await words(page, { standing: "could-not-start", reason: "archived" }), [
		"Couldn't start",
		"The session is archived.",
	]);
});

it("offers another try to the author of the message alone", async () => {
	const page = await componentPage({ facets: FACETS });
	const tried: number[] = [];
	const retry = async (root: number) => void tried.push(root);
	page.render(<RunCard retry={retry} run={runOf(page.person, { root: 7, standing: "could-not-start" })} />);
	await page.user.click(await page.screen.findByRole("button", { name: "Try again" }));
	await waitFor(() => assert.deepEqual(tried, [7]));
	const other = "01900000-0000-7000-8000-000000000009" as PersonId;
	page.render(<RunCard retry={retry} run={runOf(other, { standing: "could-not-start" })} />);
	await page.loaded();
	assert.ok(page.screen.queryByRole("button", { name: "Try again" }) === null);
});

it("names the session only to who may open it, and follows its name", async () => {
	const page = await componentPage({ as: "viewer", facets: FACETS });
	const session = sessionOf(
		await page.things.makeWorkspace({
			kind: SessionWorkspace.name,
			workspace: page.team,
			name: "Label filter",
			input: {},
			by: { kind: "manual" },
		}),
	);
	page.render(<RunCard run={runOf(page.person, { session })} />);
	const link = await page.screen.findByRole("link", { name: "Open session: Label filter" });
	assert.match(link.getAttribute("href") ?? "", new RegExp(`/${session}\\?app=pi\\.coding\\.app$`));
	await page.things.renameWorkspace({ workspace: session, name: "Archived sessions" });
	await page.screen.findByRole("link", { name: "Open session: Archived sessions" });
	await page.setRole("none");
	await page.screen.findByText("Its session is not available to you.");
	assert.ok(page.screen.queryByText(/Archived sessions/) === null);
});
