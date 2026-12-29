// A run as people see it, in the whole app with real sessions: the card beside the work itself, and the message in the
// session's transcript.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, Request, RequestInbox, sessionOf } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	DESKTOP,
	ids,
	type OpenedPage,
	openPage,
	type OpenPageOptions,
	owner,
	person,
	PHONE,
	SHOTS,
	TEST_MODEL_PROVIDER,
	thingsStore,
	type Viewport,
} from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { ChannelKind, HandleKind, MessageEntry } from "../contract.ts";
import { ChannelStore } from "../store.ts";
import { dotted, FIELD, GROUP, inView, is, isNot, message } from "./page.ts";
import { world } from "./world.ts";

let page: OpenedPage | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

/** The plugin with a short quiet: a test needn't sit out the three seconds before work counts as settled. */
const QUICK = await pluginRepository("channels");
const pace = join(QUICK, "plugins/channels/pace.ts");
await writeFile(pace, (await readFile(pace, "utf8")).replace(/QUIET_MS = \d+/, "QUIET_MS = 300"));

/** The page of `as`, or the owner's. */
async function opened(
	viewport: Viewport = DESKTOP,
	as: OpenPageOptions["as"] = owner,
	colorScheme: "light" | "dark" = "light",
) {
	page = await openPage({ plugins: [QUICK, TEST_MODEL_PROVIDER], as, viewport, colorScheme }, context);
	const made = await world(page.server, await owner(page.server, context));
	assert.deepEqual(page.server.errors, []);
	const at = (piece = "") => `/at/w/${made.project}/t/${made.channel}${piece}?app=pi.coding.app`;
	return { page, browser: page.browser, at, ...made };
}

for (const [name, viewport, colorScheme] of [
	["desktop-dark", DESKTOP, "dark"],
	["phone", PHONE, "light"],
] as const)
	it(`shows the message in its session as its author wrote it, with a way back to it: ${name}`, async () => {
		const { page, browser, by, project, channel, makeModels, say, asServer } = await opened(
			viewport,
			owner,
			colorScheme,
		);
		const provider = await makeModels(project);
		const root = await say("fix the label filter");
		const session = await asServer(async (ctx) => {
			const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
			const things = await ctx.get(Things, {});
			const maker = { kind: "person", person: by.person } as const;
			const made = await makeWorkspace(
				things,
				SessionWorkspace,
				{ workspace: project, name: "Label filter", input: { model }, by: maker },
				ctx,
			);
			const id = sessionOf(made.workspace);
			await (
				await ctx.get(SessionControl, { session: id })
			).send(
				{
					text: "[what the agent is told]\nfix the label filter",
					author: { kind: "person", person: by.person, name: by.name },
					entry: { kind: MessageEntry.kind, data: { channel, root, n: root, text: "fix the label filter" } },
					requestId: `${channel}:${root}`,
				},
				ctx,
			);
			return id;
		});
		await page.open(`/at/w/${session}?app=pi.coding.app`);
		const entry = `[data-channel-entry="${root}"]`;
		const chip = `${entry} a[data-mention-open]`;
		await browser.wait(`document.querySelector('${chip}')?.innerText.includes("general")`);
		const words = await browser.evaluate<string>(`document.querySelector('${entry}').innerText`);
		assert.match(words, /fix the label filter/);
		assert.doesNotMatch(words, /what the agent is told/);
		await browser.settled(chip);
		await browser.screenshot(`${SHOTS}/entry-${name}.png`);
		await browser.click(chip);
		await browser.wait(is(`[data-message-list="thread"] [data-message="${root}"]`));
		assert.deepEqual(browser.errors, []);
	});

/** Types a message that names the first handle `name` finds, and sends it. */
async function ask(browser: OpenedPage["browser"], name: string, words: string) {
	await browser.wait(is(FIELD));
	await browser.type(FIELD, `@${name}`);
	await browser.wait(is(`[data-suggestion-group="${HandleKind.name}"] [role="option"]`));
	await browser.wait(isNot('[data-suggestion-group="people"]'));
	await browser.enter();
	await browser.wait(isNot("[data-suggestions]"));
	await browser.type(FIELD, words);
	await browser.click("[data-composer-send]");
}

/** A script's answer that asks people a question, which stays open once the agent has ended its turn. */
const ASKS = callAnswer("codemode", {
	code: 'return await tools.pi__things__workspace__ask({ question: "Ship it?", choices: ["Yes", "No"] })',
});

type Made = Awaited<ReturnType<typeof world>>;
const modelOf = (provider: Awaited<ReturnType<Made["makeModels"]>>) => ({
	provider,
	model: ids.model("faux-1"),
	thinking: "off" as const,
});

const card = (n: number) => `${message(n)} [data-run]`;
const standing = (n: number) => `document.querySelector('${card(n)}')?.getAttribute("data-run")`;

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

it("keeps the message of someone who may not start work, and says what they need", async () => {
	const { page, browser, at, project, makeModels, makeHandle } = await opened(DESKTOP, (server) =>
		person(server, { name: "Mia" }, context),
	);
	const model = modelOf(await makeModels(project));
	await makeHandle("builder", project, { model });
	const things = await thingsStore(page.server.host, context);
	const hand = { kind: "manual" } as const;
	const party = { kind: "person", person: page.as.person } as const;
	await things.setRole({ workspace: project, party, role: "participant", source: hand, by: hand }, context);
	await page.open(at());
	await ask(browser, "builder", "ship it");
	await browser.wait(
		`document.querySelector("[data-composer]").innerText.includes("You need Editor in this project to start work.")`,
	);
	assert.match(await browser.evaluate<string>(`document.querySelector('${FIELD}').innerText`), /builder[^]*ship it/);
	assert.equal(await browser.evaluate(is(message(1))), false);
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
	] });
	await tools.regolith__channels__channel__declare({ running: "the import", waitingFor: "" });`,
});

it("sends what a button says once it is confirmed: to the thread's session, or as a new thread that opens", async () => {
	const { page, browser, at, by, project, makeModels, makeHandle } = await opened();
	const model = modelOf(await makeModels(project, [OFFERS, "Fixed.", "Shipped."]));
	await makeHandle("builder", project, { model });
	await makeHandle("reviewer", project, { model: modelOf(await makeModels(project, ["Fine."])) });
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
	await press("1");
	await browser.wait(`${said(5)}.includes("Ship it now.") && ${said(5)}.includes("with a button")`);
	await browser.wait(`${said(6)}.includes("Shipped.")`);
	assert.equal(await browser.evaluate(`document.body.innerText.includes("Still running")`), false, "it worked again");
	assert.equal(await browser.evaluate(inView(6)), true);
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
