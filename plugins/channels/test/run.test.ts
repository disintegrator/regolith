// A run as people see it, in the whole app with real sessions: the card beside the work itself, and the message in the
// session's transcript.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, Request, RequestInbox } from "@earendil-works/pi-roam/v1";
import { callAnswer, DESKTOP, type OpenedPage, owner } from "@earendil-works/pi-roam/v1/testing";
import { ChannelKind, HandleKind } from "../contract.ts";
import { ChannelStore } from "../store.ts";
import { ask, dotted, FIELD, GROUP, inView, is, isNot, message, rowOf } from "./page.ts";
import { picture, sharedPage } from "./shared-page.ts";
import { card, modelOf, RUN_PLUGINS, standing } from "./run-page.ts";

const opened = sharedPage({ plugins: RUN_PLUGINS, as: owner, viewport: DESKTOP });

/** A script's answer that asks people a question, which stays open once the agent has ended its turn. */
const ASKS = callAnswer("codemode", {
	code: 'return await tools.pi__things__workspace__ask({ question: "Ship it?", choices: ["Yes", "No"] })',
});

it("shows the work as it goes: starting, working, needs you with a mark on the channel, then settled", async () => {
	const { page, browser, at, by, project, makeModels, makeHandle } = await opened();
	const model = modelOf(await makeModels(project, [ASKS, "I asked.", "Shipped."]));
	await makeHandle("builder", project, { model });
	await page.open(at());
	await browser.wait(is(FIELD));
	await browser.evaluate(`(() => {
		globalThis.stood = [];
		new MutationObserver(() => {
			const now = document.querySelector("[data-run]")?.getAttribute("data-run");
			if (now && now !== globalThis.stood.at(-1)) globalThis.stood.push(now);
		}).observe(document.body, { subtree: true, childList: true, attributes: true });
	})()`);
	await ask(browser, "builder", "ship the label filter");
	await browser.wait(`${standing(1)} === "needs-you"`);
	assert.deepEqual(await browser.evaluate("globalThis.stood"), ["starting", "working", "needs-you"]);
	assert.match(
		await browser.evaluate<string>(`document.querySelector('${card(1)}').innerText`),
		/Needs you\s*@builder\s*1 open question\s*ship the label filter/,
	);
	await browser.wait(is(`${GROUP} [data-needs-you="1"]`));
	await answerFirst(page.server, by);
	await browser.wait(`${standing(1)} === "settled"`);
	await browser.wait(isNot(`${GROUP} [data-needs-you]`));
	assert.deepEqual(browser.errors, []);
});

/** Asks again until `holds`, for what nothing tells of. */
async function eventually(holds: () => Promise<boolean>, what: string) {
	const end = Date.now() + 4000;
	while (!(await holds())) {
		if (Date.now() > end) throw new Error(`waited 4 s for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** Answers the one question that waits for `who`. */
async function answerFirst(server: OpenedPage["server"], who: OpenedPage["as"]) {
	const client = await server.client(who, context);
	await client.root(async (ctx) => {
		const inbox = await ctx.get(RequestInbox, {});
		const { rows } = await inbox.actionablePage({ limit: 1 }, ctx);
		await (
			await ctx.get(Request, { request: rows[0]!.request })
		).answer!({ answer: { text: "Yes" } }, ctx);
	}, context);
}

it("keeps the session's worker asleep while its channel is open", async () => {
	const { page, browser, at, project, makeModels, makeHandle } = await opened();
	const model = modelOf(await makeModels(project, ["Shipped."]));
	await makeHandle("builder", project, { model });
	await page.open(at());
	await ask(browser, "builder", "ship it");
	await browser.wait(`${standing(1)} === "settled"`);
	// It goes to sleep by itself: the page that shows its card holds nothing of its own.
	const { server } = page;
	await eventually(async () => Object.keys(await server.workers(context)).length === 0, "the worker to sleep");
	await browser.reload();
	await browser.wait(is(`${card(1)} [data-run-session="ready"]`));
	// Its thread asks more of the session: where its answer is, and whether the reader may send there.
	await page.open(at("/-/1/1"));
	await browser.wait(`${is("[data-answer-link]")} && ${is('[data-reply-to="session"]')}`);
	assert.deepEqual(await page.server.workers(context), {});
	assert.deepEqual(browser.errors, []);
});

it("keeps a reply that names a second handle in a thread with work, and says why", async () => {
	const { page, browser, at, project, makeModels, makeHandle } = await opened();
	const model = modelOf(await makeModels(project, ["Shipped."]));
	await makeHandle("builder", project, { model });
	await makeHandle("reviewer", project, { model });
	await page.open(at());
	await ask(browser, "builder", "ship it");
	await browser.wait(`${standing(1)} === "settled"`);
	await browser.click(`${message(1)} [data-open-thread]`);
	await browser.wait(`${is('[data-message-list="thread"]')} && ${standing(1)} === "settled"`);
	const said = (words: string) =>
		`document.querySelector("[data-composer]").innerText.includes(${JSON.stringify(words)})`;
	await browser.wait(is('[data-reply-to="session"]'));
	await ask(browser, "reviewer", "look at it");
	await browser.wait(said("Name one handle in a message."));
	assert.deepEqual(browser.errors, []);
});

it("brings an answer into the thread, which its author is told of, and goes on with a reply", async () => {
	const { page, browser, at, project, channel, makeModels, makeHandle } = await opened();
	const model = modelOf(await makeModels(project, ["The filter works.\n\nIt has a test.", "Shipped."]));
	await makeHandle("builder", project, { model });
	await page.open(at());
	await ask(browser, "builder", "fix the filter");
	await browser.wait(is(card(1)));
	await page.open(`/at/w/${project}?app=pi.coding.app`);
	await browser.wait(dotted(channel));
	await page.open(at());
	await browser.wait(`document.querySelector('${message(1)}')?.innerText.includes("1 reply")`);
	assert.equal(await browser.evaluate(`document.body.innerText.includes("The filter works.")`), false);
	await browser.click(`${message(1)} [data-open-thread]`);
	const said = (n: number) => `document.querySelector('${message(n)} [data-answer]')?.innerText ?? ""`;
	await browser.wait(`(${said(2)}).includes("The filter works.")`);
	assert.doesNotMatch(await browser.evaluate<string>(said(2)), /It has a test/);
	await browser.wait(is('[data-reply-to="session"]'));
	await browser.type(FIELD, "ship it");
	await browser.click("[data-composer-send]");
	await browser.wait(`(${said(4)}).includes("Shipped.")`);
	await browser.wait(`!(${dotted(channel)})`);
	assert.deepEqual(browser.errors, []);
});

it("gives the page no word of an answer that is posted as a link", async () => {
	const { page, browser, at, by, project, channel, makeModels, makeHandle } = await opened();
	const model = modelOf(await makeModels(project, ["Swordfish."]));
	await makeHandle("builder", project, { model });
	const client = await page.server.client(by, context);
	await client.root(async (ctx) => {
		const held = await ctx.get(ChannelKind.contract, { workspace: project, thing: channel });
		await held.configure!({ answers: "link" }, ctx);
	}, context);
	await page.open(at());
	await ask(browser, "builder", "what is the word?");
	await browser.wait(`${standing(1)} === "settled"`);
	await page.open(at("/-/1/1"));
	await browser.wait(is('[data-answer="link"] [data-answer-link]'));
	assert.equal(await browser.evaluate(`document.documentElement.outerHTML.includes("Swordfish")`), false);
	// It is the session's to show.
	await browser.click("[data-answer-link]");
	await browser.wait(`document.body.innerText.includes("Swordfish.")`);
	assert.deepEqual(browser.errors, []);
});

/** A script's answer in which a run's agent offers a button for its own thread and one for the reviewer, and declares. */
const OFFERS = callAnswer("codemode", {
	code: `await tools.regolith__channels__channel__offer({ buttons: [
		{ label: "Ship it", text: "Ship it now." },
		{ label: "Review", text: "Review it.", handle: "reviewer" },
		{ label: "Audit", text: "Audit it.", handle: "reviewer" },
	] });
	await tools.regolith__channels__channel__declare({ running: "the import", waitingFor: "" });`,
});

it("sends what a button says once it is confirmed: to the thread's session, or as a new thread, which opens but in the pane", async () => {
	const { page, browser, at, by, project, makeModels, makeHandle } = await opened();
	const model = modelOf(await makeModels(project, [OFFERS, "Fixed.", "Shipped."]));
	await makeHandle("builder", project, { model });
	await makeHandle("reviewer", project, { model: modelOf(await makeModels(project, ["Fine.", "Fine."])) });
	await page.open(at());
	await ask(browser, "builder", "fix it");
	await browser.wait(`document.querySelector('${card(1)}')?.innerText.includes("Still running: the import")`);
	await page.open(at("/-/1/1"));
	const press = async (id: string) => {
		await browser.click(`${message(2)} [data-action="${id}"] button`);
		await browser.click(`[data-action-question="${id}"] [data-things-confirm-go]`);
	};
	const said = (n: number) => `(document.querySelector('${message(n)}')?.innerText ?? "")`;
	await press("2");
	await browser.wait(`${said(3)}.includes("Review it.") && location.pathname.endsWith("/-/3/3")`);
	await browser.wait(`${said(4)}.includes("Fine.")`);
	await browser.back();
	await browser.wait(`${said(2)}.includes("${by.name} pressed this")`);
	// Beside the session it leaves the reader there, and shows the way.
	await browser.click(`${card(1)} [data-run-session="ready"]`);
	await browser.click("[data-thread-beside]");
	await press("3");
	await browser.wait(is('[data-to-channel="5"]'));
	assert.match(await browser.evaluate<string>("location.pathname"), /~side\/.*\/1\/1$/);
	assert.equal(await browser.evaluate(is(message(5))), false);
	await browser.click('[data-to-channel="5"]');
	await browser.wait(`${said(5)}.includes("Audit it.") && location.pathname.endsWith("/-/5/5")`);
	await browser.wait(`${said(6)}.includes("Fine.")`);
	await page.open(at("/-/1/1"));
	await press("1");
	await browser.wait(`${said(7)}.includes("Ship it now.") && ${said(7)}.includes("with a button")`);
	await browser.wait(`${said(8)}.includes("Shipped.")`);
	assert.equal(await browser.evaluate(`document.body.innerText.includes("Still running")`), false, "it worked again");
	assert.equal(await browser.evaluate(inView(8)), true);
	assert.deepEqual(browser.errors, []);
});

it("starts work from a Global channel once a project is named, and says before sending that it takes one", async () => {
	const { page, browser, pi, project, makeModels, makeHandle, makeChannel } = await opened();
	const lobby = await makeChannel("lobby", pi);
	await makeHandle("builder", pi, { model: modelOf(await makeModels(pi, ["Swordfish."])) });
	await makeHandle("builder-of-the-shop", project);
	await page.open(`/at/w/${project}/t/${lobby}?app=pi.coding.app`);
	// Come upon in a project, it is opened where it lives, and marked in the sidebar.
	await browser.wait(
		`${is(`${rowOf(lobby)}[aria-current="page"]`)} && location.pathname.endsWith("/w/${pi}/t/${lobby}")`,
	);
	await browser.wait(is(FIELD));
	await browser.type(FIELD, "@builder");
	const handles = `[...document.querySelectorAll('[data-suggestion-group="${HandleKind.name}"] [role="option"]')]`;
	await browser.wait(`${handles}.length > 0 && ${isNot('[data-suggestion-group="people"]')}`);
	assert.equal(await browser.evaluate(`${handles}.length`), 1, "the project's own handle can't be used here");
	await browser.enter();
	const said = (words: string) =>
		`document.querySelector("[data-composer]").innerText.includes(${JSON.stringify(words)})`;
	await browser.wait(said("Name the project to work in as well"));
	await browser.type(FIELD, "fix the footer in ");
	await browser.click("[data-composer-send]");
	await browser.wait(said("Name one project to start work in."));
	await browser.settled('[data-notice="negative"]');
	await picture(browser, "global-refused");
	await browser.type(FIELD, "@Webshop");
	await browser.wait(is('[data-suggestion-group="regolith.channels.project"] [role="option"]'));
	await browser.settled("[data-suggestions]");
	await browser.enter();
	await browser.wait(said("Starts work in Webshop. Everyone in this Pi can read that name here."));
	await browser.settled("[data-composer]");
	await picture(browser, "global-named");
	await browser.click("[data-composer-send]");
	await browser.wait(`document.querySelector('${message(1)}')?.innerText.includes("1 reply")`);
	await browser.click(`${message(1)} [data-open-thread]`);
	await browser.wait(is('[data-answer="link"] [data-answer-link]'));
	assert.equal(await browser.evaluate(`document.body.innerText.includes("Swordfish")`), false);
	await picture(browser, "global-thread");
	assert.deepEqual(browser.errors, []);
});

it("tries again, for its author, what could not start", async () => {
	const { page, browser, at, by, project, channel, makeModels, makeHandle, asServer } = await opened();
	const model = modelOf(await makeModels(project, ["Shipped."]));
	const builder = await makeHandle("builder", project, { model });
	await asServer(async (ctx) => {
		const store = await ctx.get(ChannelStore, {});
		await store.begin(
			{
				message: {
					channel,
					root: 0,
					author: { kind: "person", person: by.person, name: by.name },
					kind: "said",
					parts: ["ship it"],
					audience: "everyone",
					answer: null,
				},
				beginning: {
					handle: builder,
					handleName: "builder",
					startedBy: { person: by.person, name: by.name },
					cap: 5,
				},
			},
			ctx,
		);
		await store.couldNotStart({ channel, root: 1, reason: "interrupted" }, ctx);
	});
	await page.open(at());
	await browser.wait(`${standing(1)} === "could-not-start"`);
	await browser.click("[data-run-retry]");
	await browser.wait(`${standing(1)} === "settled"`);
	assert.deepEqual(browser.errors, []);
});
