// A facilitated team from start to finish as a person has it, in the whole app with real sessions whose models answer by a
// script: named, started, asked a question, written to, paused, resumed, and its answer, which says what wasn't checked.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, ThingsList, until, withTicks } from "@earendil-works/pi-roam/v1";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, owner, within } from "@earendil-works/pi-roam/v1/testing";
import { HandleKind } from "../contract.ts";
import { FIELD, is, isNot, message } from "./page.ts";
import { modelOf, RUN_PLUGINS } from "./run-page.ts";
import { FINISH, script, step, tool } from "./seats-scripts.ts";
import { picture, sharedPage } from "./shared-page.ts";

const opened = sharedPage({ plugins: RUN_PLUGINS, as: owner, viewport: DESKTOP });
const team = (root: number) => `document.querySelector('${message(root)} [data-team]')`;
const says = (root: number, words: string) => `${team(root)}?.textContent.includes(${JSON.stringify(words)})`;
const stands = (root: number, standing: string) => is(`${message(root)} [data-team="${standing}"]`);

type Page = Awaited<ReturnType<typeof opened>>;
/** What new sessions in the project work with: the facilitator's model. */
const setDefault = (page: Page["page"], project: Page["project"], model: Awaited<ReturnType<Page["makeModels"]>>) =>
	page.server.host.root(async (ctx) => {
		const { list } = await ctx.get(ThingsList, { workspace: project, kind: SessionDefaultsKind.name, from: "here" });
		const { rows } = await until(list, (now) => now.rows.length > 0, within("the defaults", ctx));
		const its = { workspace: project, thing: rows[0]!.thing as never };
		const defaults = withTicks(await ctx.get(SessionDefaultsKind.contract, its), "edit")!;
		await defaults.setFields({ model: modelOf(model) }, ctx);
	}, context);
/** Its sessions are removed next: one whose worker still tells something would have that cut off. */
async function workersGone({ server }: Page["page"]) {
	for (const limit = Date.now() + 4000; Object.keys(await server.workers(context)).length > 0;) {
		assert.ok(Date.now() < limit, "timed out waiting for the workers to be gone");
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}
/** Names both members in the field. */
async function nameBoth(browser: Page["browser"]) {
	for (const name of ["builder", "reviewer"]) {
		await browser.type(FIELD, `@${name}`);
		await browser.wait(is(`[data-suggestion-group="${HandleKind.name}"] [role="option"]`));
		await browser.wait(isNot('[data-suggestion-group="people"]'));
		await browser.enter();
		await browser.wait(isNot("[data-suggestions]"));
	}
}

it("a team goes from its start to an answer that says what wasn't checked", async () => {
	const { page, browser, at, project, makeModels, makeHandle } = await opened();
	const ask = script(
		`const w = ${tool("claim")}; return ${tool("ask", `{ text: "Which side?", recommendation: "Left: it is shorter.", options: ["Left", "Right"] }`)}`,
	);
	const plan = script(
		`const w = ${tool("claim")}; return [w, ${tool("assign", JSON.stringify({ steps: [step("reviewer", { purpose: "Check the contrast", check: "contrast", required: true })], next: null }))}]`,
	);
	const part = FINISH.replace("complete", "partial");
	const chair = await makeModels(project, [ask, "Asked.", plan, "Given.", part, "It is on the left.\n\nThe rest."]);
	await setDefault(page, project, chair);
	const block = script(
		`const w = ${tool("claim")}; return ${tool("block", `{ work: w.work, attempt: w.attempt, why: "No device" }`)}`,
	);
	await makeHandle("builder", project, { model: modelOf(await makeModels(project, [])) });
	await makeHandle("reviewer", project, { model: modelOf(await makeModels(project, [block, "Blocked."])) });

	await page.open(at());
	await browser.wait(is(FIELD));
	await nameBoth(browser);
	await browser.type(FIELD, "put it somewhere");
	await browser.wait(
		`document.querySelector('[data-starts-team="2"]')?.textContent.startsWith("Send to team: @builder and @reviewer.")`,
	);
	await picture(browser, "team-composer");
	await browser.click("[data-composer-send]");
	await browser.wait(stands(1, "needs-you"));
	await browser.wait(says(1, "Which side?"));
	await picture(browser, "team-needs-you");
	// To the question, from the card in the channel.
	await browser.click(`${message(1)} [data-team-needs="question"] button`);
	await browser.wait(is('[data-team-option="1"]'));
	await picture(browser, "team-question");
	await browser.click('[data-team-option="1"]');
	await browser.wait(
		`document.querySelector('[data-team-question="answered"]')?.textContent.includes("answered: Left")`,
	);
	await browser.wait(stands(1, "partial"));
	await browser.wait(says(1, "Not checked: contrast (@reviewer couldn't do it)."));
	await browser.wait(is('[data-answer="folded"]'));
	assert.match(
		await browser.evaluate<string>(`document.querySelector("[data-team-gap]").textContent`),
		/^Partial answer\. Not checked: contrast/,
	);
	assert.ok(
		await browser.evaluate(`document.querySelector('[data-answer]').textContent.includes("It is on the left.")`),
	);
	await browser.wait(isNot("[data-to-team]"));
	await browser.click(`${message(1)} [data-team-sessions]`);
	await browser.wait(`document.querySelectorAll('${message(1)} [data-team-session]').length === 3`);
	await picture(browser, "team-answer");
	await workersGone(page);
});

it("a team is paused, written to, resumed and ended from its card", async () => {
	const { page, browser, at, project, makeModels, makeHandle } = await opened();
	const chair = await makeModels(project, [
		script(`return ${tool("ask", `{ text: "?", recommendation: "", options: [] }`)}`),
		"Hm.",
		"Hm.",
		"Hm.",
	]);
	await setDefault(page, project, chair);
	for (const name of ["builder", "reviewer"])
		await makeHandle(name, project, { model: modelOf(await makeModels(project, [])) });
	await page.open(at());
	await browser.wait(is(FIELD));
	await nameBoth(browser);
	await browser.type(FIELD, "count them");
	await browser.click("[data-composer-send]");
	await browser.wait(is(`${message(1)} [data-team-act="pause"]`));
	await browser.click(`${message(1)} [data-team-act="pause"]`);
	await browser.wait(is(`${message(1)} [data-team-act="resume"]`));
	await browser.click(`${message(1)} [data-open-thread], [data-open-thread="1"]`);
	await browser.wait(is('[data-to-team="team"]'));
	await browser.type(FIELD, "Mind the footer");
	await browser.click("[data-composer-send]");
	await browser.wait(is(message(2)));
	await browser.click(`${message(1)} [data-team-act="resume"]`);
	await browser.wait(is(`${message(1)} [data-team-act="pause"]`));
	await browser.click(`${message(1)} [data-team-act="end"]`);
	await browser.wait(is("[data-team-end]"));
	await browser.settled("[data-team-end]");
	await picture(browser, "team-end");
	await browser.evaluate(
		`[...document.querySelectorAll('[data-team-end] button, [data-team-end] ~ * button')].find((each) => each.textContent === "End team").setAttribute("data-really", "")`,
	);
	await browser.click("[data-really]");
	await browser.wait(stands(1, "ended"));
	await browser.wait(isNot("[data-to-team]"));
	await picture(browser, "team-ended");
	await workersGone(page);
});
