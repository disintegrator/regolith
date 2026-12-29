// A run as people see it, in the whole app with real sessions: the card beside the work itself, and the message in the
// session's transcript.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, Request, RequestInbox, until } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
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
import { ChannelKind, HandleKind, HandleMention } from "../contract.ts";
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

/** The menu of a session's row in the sidebar, and whether it offers the session's thread. */
const THREAD_ACTION = '[data-coding-action="regolith.channels.open-thread"]';
async function openMenuOf(browser: OpenedPage["browser"], session: string) {
	const row = `[data-coding-places] [data-coding-row="${session}"]`;
	await browser.wait(is(row));
	await browser.evaluate(
		`document.querySelector('${row}').parentElement.querySelector("[data-coding-more]").setAttribute("data-menu-of", "${session}")`,
	);
	await browser.click(`[data-menu-of="${session}"]`);
	await browser.settled('[role="menu"]');
}

const LONG = Array.from({ length: 80 }, (_, at) => `Line ${at + 1} of a long answer.`).join("\n\n");
const PANE = '[data-channel-view="thread"]:not(:has([data-leave-thread]))';

for (const [name, viewport, colorScheme] of [
	["desktop-dark", DESKTOP, "dark"],
	["phone", PHONE, "light"],
] as const)
	it(`goes from a message to its session, to the thread beside it, and back to both, a press each: ${name}`, async () => {
		const { page, browser, at, project, channel, makeModels, makeHandle, say } = await opened(
			viewport,
			owner,
			colorScheme,
		);
		const model = modelOf(await makeModels(project, ["The filter works.", `Shipped.\n\n${LONG}`]));
		await makeHandle("builder", project, { model });
		await page.open(at());
		await ask(browser, "builder", "fix it");
		await browser.wait(`document.querySelector('${message(1)}')?.innerText.includes("1 reply")`);
		await browser.click(`${message(1)} [data-run-session="ready"]`);
		const entry = '[data-channel-entry="1"]';
		await browser.wait(`document.querySelector('${entry} [data-to-channel]')?.innerText.includes("general")`);
		assert.match(await browser.evaluate<string>(`document.querySelector('${entry}').innerText`), /^@builder fix it/);
		await browser.settled(entry);
		await browser.screenshot(`${SHOTS}/entry-${name}.png`);
		await browser.click("[data-thread-beside]");
		await browser.wait(is(`${PANE} [data-reply-to="session"]`));
		await browser.reload();
		await browser.wait(is(`${PANE} [data-reply-to="session"]`));
		// What is read here isn't seen in the channel.
		await say("Does it?", { root: 1, as: await person(page.server, { name: "Anna" }, context) });
		await browser.wait(is(`${PANE} ${message(3)}`));
		await browser.wait(dotted(channel));
		await browser.screenshot(`${SHOTS}/pane-${name}.png`);
		await browser.type(FIELD, "ship it");
		await browser.click(`${PANE} [data-composer-send]`);
		await browser.wait(`document.querySelector('${message(5)}')?.innerText.includes("Shipped.")`);
		assert.ok(await browser.evaluate(dotted(channel)));
		await browser.click(`${PANE} [data-to-channel]`);
		await browser.wait(is("[data-leave-thread]"));
		const address = () => browser.evaluate<string>("location.pathname");
		assert.ok((await address()).endsWith(`/${project}/t/${channel}/-/1/1`), "in the project, not in the session");
		// The first answer's link opens the session at it, far above its end.
		await browser.click(`${message(2)} [data-answer-link]`);
		await browser.wait(`(() => {
			const box = document.querySelector('${entry}')?.getBoundingClientRect();
			return box !== undefined && box.top >= 0 && box.bottom <= innerHeight;
		})()`);
		assert.deepEqual(browser.errors, []);
	});

it("offers a session's thread in the menu of its row, and of no other's, and opens it in the project", async () => {
	const { page, browser, at, by, project, channel, makeModels, makeHandle, asServer } = await opened();
	const model = modelOf(await makeModels(project));
	await makeHandle("builder", project, { model });
	const other = await asServer(async (ctx) => {
		const made = {
			workspace: project,
			name: "By hand",
			input: {},
			by: { kind: "person", person: by.person } as const,
		};
		return (await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, made, ctx)).workspace;
	});
	await page.open(at());
	await ask(browser, "builder", "fix it");
	await browser.wait(is(`${card(1)} [data-run-session="ready"]`));
	const session = await browser.evaluate<string>(
		`new URL(document.querySelector('${card(1)} a').href).pathname.split("/").at(-1)`,
	);
	await openMenuOf(browser, other);
	assert.equal(await browser.evaluate(is(THREAD_ACTION)), false);
	await browser.escape();
	await browser.wait(isNot('[role="menu"]'));
	await openMenuOf(browser, session);
	await browser.settled(THREAD_ACTION);
	await browser.screenshot(`${SHOTS}/row-menu.png`);
	await browser.click(THREAD_ACTION);
	await browser.wait(`${is("[data-leave-thread]")} && location.pathname.endsWith("/${project}/t/${channel}/-/1/1")`);
	// One step, although its address was put right.
	await browser.back();
	await browser.wait(is('[data-message-list="channel"]'));
	assert.deepEqual(browser.errors, []);
});

it("gives a guest of the session alone its thread, through the session, until the role goes", async () => {
	const { page, browser, by, project, channel, makeModels, makeHandle } = await opened(DESKTOP, (server) =>
		person(server, { name: "Mia" }, context),
	);
	const builder = await makeHandle("builder", project, { model: modelOf(await makeModels(project)) });
	const session = await (
		await page.server.client(by, context)
	).root(async (ctx) => {
		const held = await ctx.get(ChannelKind.contract, { workspace: project, thing: channel });
		const named = mentionPart(HandleMention, { workspace: project, thing: builder }, "builder");
		await held.post!({ root: 0, parts: [named, " fix it"], audience: "everyone" }, ctx);
		const { rows } = await until(held.runs!, (list) => list.rows[0]?.standing === "settled", ctx);
		return rows[0]!.session!;
	}, context);
	const things = await thingsStore(page.server.host, context);
	const hand = { kind: "manual" } as const;
	const guest = { workspace: session, party: { kind: "person", person: page.as.person } } as const;
	await things.setRole({ ...guest, role: "participant", source: hand, by: hand }, context);
	await page.open(`/at/w/${session}?app=pi.coding.app`);
	await browser.click("[data-thread-beside]");
	await browser.wait(is(`${PANE} [data-reply-to="session"]`));
	await browser.click(`${PANE} [data-to-channel]`);
	await browser.wait(`${is("[data-leave-thread]")} && location.pathname.endsWith("/${session}/t/${channel}/-/1/1")`);
	await browser.back();
	await browser.wait(is(`${PANE} ${message(1)}`));
	await things.unsetRole(guest, context);
	await browser.wait(`!document.body.innerText.includes("fix it")`);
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

it("starts work from a Global channel once a project is named, and says before sending that it takes one", async () => {
	const { page, browser, pi, project, makeModels, makeHandle, makeChannel } = await opened();
	const lobby = await makeChannel("lobby", pi);
	await makeHandle("builder", pi, { model: modelOf(await makeModels(pi, ["Swordfish."])) });
	await makeHandle("builder-of-the-shop", project);
	await page.open(`/at/w/${project}/t/${lobby}?app=pi.coding.app`);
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
	await browser.screenshot(`${SHOTS}/global-refused.png`);
	await browser.type(FIELD, "@Webshop");
	await browser.wait(is('[data-suggestion-group="regolith.channels.project"] [role="option"]'));
	await browser.settled("[data-suggestions]");
	await browser.enter();
	await browser.wait(said("Starts work in Webshop. Everyone in this Pi can read that name here."));
	await browser.settled("[data-composer]");
	await browser.screenshot(`${SHOTS}/global-named.png`);
	await browser.click("[data-composer-send]");
	await browser.wait(`document.querySelector('${message(1)}')?.innerText.includes("1 reply")`);
	await browser.click(`${message(1)} [data-open-thread]`);
	await browser.wait(is('[data-answer="link"] [data-answer-link]'));
	assert.equal(await browser.evaluate(`document.body.innerText.includes("Swordfish")`), false);
	await browser.screenshot(`${SHOTS}/global-thread.png`);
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
