// What several people see of one channel, in the whole app: the sidebar's group and its dots hang on roles, marks and
// the Coding app's sidebar together, and the composer's list of people on every other plugin's.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, setRowFacts, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, type PagePerson, person, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { type ChannelId, ChannelKind, HandleKind, MESSAGE_BYTES_MAX } from "../contract.ts";
import { ChannelStore } from "../store.ts";
import { ask, dotted, FIELD, GROUP, inView, is, isNot, message, rowOf, written } from "./page.ts";
import { MIA, picture, sharedPage } from "./shared-page.ts";

const HAND = { kind: "manual" } as const;
const opened = sharedPage({ as: MIA, viewport: DESKTOP });

/** The page of Mia, who has no role yet, over what the owner made. */
async function asMia() {
	const { page, ...made } = await opened();
	const things = await thingsStore(page.server.host, context);
	const mia = page.as;
	const give = (
		who: PagePerson,
		workspace: WorkspaceId,
		role: "viewer" | "participant" | "editor",
		thing?: ChannelId,
	) =>
		things.setRole(
			{
				workspace,
				...(thing === undefined ? {} : { thing }),
				party: { kind: "person", person: who.person },
				role,
				source: HAND,
				by: HAND,
			},
			context,
		);
	const home = `/at/w/${made.project}?app=pi.coding.app`;
	return { page, home, mia, things, give, ...made };
}

/** Where the words of the element `selector` finds start, and the icon before them; null: none is shown. */
const columnsOf = (selector: string) => `(() => {
	const at = document.querySelector(${JSON.stringify(selector)});
	const words = document.createRange();
	words.selectNodeContents(document.createTreeWalker(at, NodeFilter.SHOW_TEXT).nextNode());
	const { left } = words.getBoundingClientRect();
	const icons = [...at.closest("li, button").querySelectorAll("svg")].filter((each) => each.checkVisibility());
	const icon = icons.map((each) => each.getBoundingClientRect().left).find((each) => each < left);
	return [icon === undefined ? null : Math.round(icon), Math.round(left)];
})()`;

const names = `[...document.querySelectorAll('${GROUP} [data-coding-thing]')].map((each) => each.querySelector('[data-coding-row-name]').innerText)`;

describe("the Channels group", () => {
	it("lists a project's channels for its member, a Global one too, by name, and none of another project", async () => {
		const { page, browser, home, give, mia, project, pi, makeProject, makeChannel } = await asMia();
		await give(mia, project, "viewer");
		const announcements = await makeChannel("announcements", pi);
		await makeChannel("random", project);
		await makeChannel("secret", await makeProject("Payroll"));
		await page.open(home);
		await browser.wait(`${names}.length === 3`);
		assert.deepEqual(await browser.evaluate(names), ["announcements", "general", "random"]);
		// The heading has the icon for them all; its icon and words, and their names, stand in the columns of Search above.
		const [icon, words] = await browser.evaluate<[number, number]>(columnsOf("[data-command-menu-button]"));
		assert.deepEqual(await browser.evaluate(columnsOf(`${GROUP} button[aria-expanded]`)), [icon, words]);
		assert.deepEqual(await browser.evaluate(columnsOf(rowOf(announcements))), [null, words]);
		// Open, it is marked, though it lives where she has no role.
		await browser.click(rowOf(announcements));
		await browser.wait(is(`${rowOf(announcements)}[aria-current="page"]`));
		assert.deepEqual(browser.errors, []);
	});

	it("lists every channel, past the first page of 50", async () => {
		const { page, browser, home, give, mia, project, makeChannel } = await asMia();
		await give(mia, project, "viewer");
		await Promise.all(Array.from({ length: 54 }, (_, at) => makeChannel(`topic ${at + 10}`, project)));
		await page.open(home);
		await browser.wait(`${names}.length === 55`);
		assert.deepEqual(browser.errors, []);
	});

	it("starts unread what was said before someone came, and not what is empty; reading clears it", async () => {
		const { page, browser, home, give, mia, project, channel, makeChannel, say } = await asMia();
		await give(mia, project, "participant");
		const empty = await makeChannel("empty", project);
		await say("Said before");
		await page.open(home);
		await browser.wait(`${is(rowOf(empty))} && ${is(rowOf(channel))}`);
		await browser.wait(dotted(channel));
		assert.equal(await browser.evaluate(dotted(empty)), false);
		await browser.click(rowOf(channel));
		await browser.wait(inView(1));
		await browser.wait(`!(${dotted(channel)})`);
		// Something new while they are elsewhere.
		await browser.click(rowOf(empty));
		await browser.wait(isNot(message(1)));
		await say("Said later");
		await browser.wait(dotted(channel));
		assert.deepEqual(browser.errors, []);
	});

	it("folds to its heading, which still says what is new, and stays so over a reload", async () => {
		const { page, browser, home, give, mia, project, channel, makeChannel, say } = await asMia();
		await give(mia, project, "participant");
		const other = await makeChannel("other", project);
		await page.open(home);
		await browser.wait(`${is(rowOf(channel))} && ${is(rowOf(other))}`);
		await browser.click(`${GROUP} button[aria-expanded="true"]`);
		await browser.wait(isNot(rowOf(channel)));
		const news = `${GROUP} [data-folded-end] [data-session-mark="unread"]`;
		assert.equal(await browser.evaluate(is(news)), false);
		await say("Something new");
		await browser.wait(is(news));
		await picture(browser, "folded");
		await page.open(home);
		await browser.wait(is(news));
		assert.equal(await browser.evaluate(is(rowOf(channel))), false);
		// Unfolded again, also for the cases after this one: it is the browser that remembers.
		await browser.click(`${GROUP} button[aria-expanded="false"]`);
		await browser.wait(`${dotted(channel)} && ${isNot(news)}`);
		assert.deepEqual(browser.errors, []);
	});

	it("shows no dot for the reader's own message, not for a moment", async () => {
		const { page, browser, at, give, mia, project, channel, makeChannel } = await asMia();
		await give(mia, project, "participant");
		await page.open(at());
		await browser.wait(`${is(rowOf(channel))} && ${is(FIELD)}`);
		await browser.evaluate(`(() => {
			globalThis.dots = 0;
			new MutationObserver(() => { if (${dotted(channel)}) globalThis.dots++; }).observe(document.body, { childList: true, subtree: true });
		})()`);
		await browser.type(FIELD, "Mine");
		await browser.click("[data-composer-send]");
		await browser.wait(is(message(1)));
		// A channel made after it is in the same list: once it is drawn, so is what the message changed.
		const later = await makeChannel("later", project);
		await browser.wait(is(rowOf(later)));
		assert.equal(await browser.evaluate("globalThis.dots"), 0);
		assert.equal(await browser.evaluate(dotted(channel)), false);
		assert.deepEqual(browser.errors, []);
	});

	it("says that work waits for a person, in words and beside the unread dot", async () => {
		const { page, browser, home, give, mia, project, channel, say, asServer } = await asMia();
		await give(mia, project, "viewer");
		await say("One");
		await asServer(async (ctx) =>
			setRowFacts(
				await ctx.get(Things, {}),
				ChannelKind,
				{ row: channel, summary: { newest: 1, needsYou: 2 } },
				ctx,
			),
		);
		await page.open(home);
		await browser.wait(dotted(channel));
		const mark = `document.querySelector('${rowOf(channel)}').closest("li").querySelector("[data-needs-you]")`;
		assert.equal(await browser.evaluate(`${mark}.getAttribute("aria-label")`), "2 sessions wait for a person");
		assert.equal(await browser.evaluate(`${mark}.innerText.trim()`), "2");
		assert.deepEqual(browser.errors, []);
	});

	it("tells two channels of one name apart by their places, and makes a new one where the reader may", async () => {
		const { page, browser, home, give, mia, project, makeProject, makeChannel } = await asMia();
		const other = await makeProject("Payroll");
		await give(mia, project, "editor");
		await give(mia, other, "viewer");
		await makeChannel("general", other);
		await page.open(home);
		const texts = `[...document.querySelectorAll('${GROUP} li')].map((each) => each.innerText.split("\\n").join(" ").trim())`;
		await browser.wait(`${texts}.length === 2`);
		assert.deepEqual((await browser.evaluate<string[]>(texts)).toSorted(), ["general Payroll", "general Webshop"]);
		await browser.wait(`location.pathname.startsWith("/w/")`);
		await browser.click(`${GROUP} [aria-label="New channel"]`);
		// It waits for its name: nothing is made before the person says so.
		await browser.settled("[data-sheet-frame]");
		await picture(browser, "new-channel");
		// The title is open for writing, and what is typed takes the place of what stands there.
		await browser.wait(is("[data-things-make-name]:focus"));
		await browser.evaluate(written("releases"));
		assert.equal((await browser.evaluate<string[]>(texts)).length, 2);
		await browser.enter();
		await browser.wait(`${texts}.includes("releases") && ${is(FIELD)} && ${isNot("[data-sheet-frame]")}`);
		assert.deepEqual(browser.errors, []);
	});
});

/** The list after `@`: each group with its items. */
const OFFERED = `[...document.querySelectorAll("[data-suggestion-group]")].map((group) => [
	group.getAttribute("data-suggestion-group"),
	[...group.querySelectorAll('[role="option"]')].map((each) => each.innerText.split("\\n")[0]),
])`;
const SETTLED = `(() => {
	const now = JSON.stringify(${OFFERED});
	const same = globalThis.offered === now;
	globalThis.offered = now;
	return same && now !== "[]";
})()`;
const OURS = "regolith.channels.person";

describe("the composer", () => {
	it("offers the people Pi Roam's own list misses, each once, and sends them as people", async () => {
		const { page, browser, at, give, mia, things, project, channel, asServer } = await asMia();
		await give(mia, project, "participant");
		const greta = await person(page.server, { name: "Greta" }, context);
		const group = await things.makeGroup({ name: "Designers", managedBy: { kind: "people" } }, context);
		for (const each of [greta, mia]) await things.addToGroup({ group, person: each.person, source: HAND }, context);
		await things.setRole(
			{ workspace: project, party: { kind: "group", group }, role: "editor", source: HAND, by: HAND },
			context,
		);
		const carl = await person(page.server, { name: "Carl" }, context);
		await give(carl, project, "participant", channel);
		await page.open(at());
		await browser.wait(is(FIELD));
		await browser.type(FIELD, "@");
		await browser.wait(is("[data-suggestions]"));
		await browser.wait(`${SETTLED} && ${is(`[data-suggestion-group="${OURS}"]`)}`);
		const offered = new Map(await browser.evaluate<[string, string[]][]>(OFFERED));
		assert.ok(offered.get("people")?.includes("Mia"));
		assert.deepEqual(offered.get(OURS), ["Carl", "Greta"]);
		await browser.type(FIELD, "Gre");
		await browser.wait(SETTLED);
		await browser.enter();
		await browser.click("[data-composer-send]");
		await browser.wait(is(`${message(1)} a[data-said-mention="pi.mentions.party"]`));
		const said = await asServer(
			async (ctx) => (await (await ctx.get(ChannelStore, {})).top.of.page({ channel }, 1, ctx)).items[0]?.parts,
		);
		assert.deepEqual(said?.[0], {
			kind: "mention",
			type: "pi.mentions.party",
			subject: { kind: "person", person: greta.person },
			label: "Greta",
		});
		assert.deepEqual(browser.errors, []);
	});

	it("offers the handles of its place and of the places above, the nearest first", async () => {
		const { page, browser, at, give, mia, pi, project, makeHandle, makeProject } = await asMia();
		await give(mia, project, "participant");
		await makeHandle("builder", pi);
		await makeHandle("builder", project);
		await makeHandle("reviewer", project);
		await makeHandle("bookkeeper", await makeProject("Payroll"));
		await page.open(at());
		await browser.wait(is(FIELD));
		await browser.type(FIELD, "@");
		await browser.wait(is("[data-suggestions]"));
		await browser.wait(`${SETTLED} && ${is(`[data-suggestion-group="${HandleKind.name}"]`)}`);
		const handles = `[...document.querySelectorAll('[data-suggestion-group="${HandleKind.name}"] [role="option"]')].map((each) => each.innerText.split("\\n").join(" "))`;
		assert.deepEqual((await browser.evaluate<string[]>(handles)).toSorted(), [
			"builder",
			"builder Global",
			"reviewer",
		]);
		await browser.type(FIELD, "builder");
		await browser.wait(SETTLED);
		assert.deepEqual(await browser.evaluate(handles), ["builder", "builder Global"]);
		// Enter picks the first. A click could miss: the list moves as it shrinks.
		await browser.enter();
		await browser.wait(is(`${FIELD} [data-mention-type="${HandleKind.name}"]`));
		assert.deepEqual(browser.errors, []);
	});

	it("offers none of them in a session's composer", async () => {
		const { page, browser, by, give, mia, project, channel, makeHandle, asServer } = await asMia();
		await makeHandle("builder", project);
		await give(mia, project, "editor");
		const carl = await person(page.server, { name: "Carl" }, context);
		await give(carl, project, "participant", channel);
		const session = await asServer(async (ctx) => {
			const maker = { kind: "person", person: by.person } as const;
			const made = { workspace: project, name: "Work", input: {}, by: maker };
			return (await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, made, ctx)).workspace;
		});
		await page.open(`/at/w/${session}?app=pi.coding.app`);
		const field = '[data-composer-field] [contenteditable="true"]';
		await browser.wait(`location.pathname.includes("${session}") && ${is(field)}`);
		await browser.type(field, "@");
		await browser.wait(is("[data-suggestions]"));
		await browser.wait(SETTLED);
		assert.equal(new Map(await browser.evaluate<[string, string[]][]>(OFFERED)).has(OURS), false);
		assert.equal(new Map(await browser.evaluate<[string, string[]][]>(OFFERED)).has(HandleKind.name), false);
		assert.deepEqual(browser.errors, []);
	});

	it("keeps a draft for the channel and one for each thread, over a reload", async () => {
		const { page, browser, at, give, mia, project, say } = await asMia();
		await give(mia, project, "participant");
		const root = await say("One");
		const text = `document.querySelector('${FIELD}')?.innerText.trim()`;
		await page.open(at());
		await browser.wait(is(FIELD));
		await browser.type(FIELD, "For the channel");
		await browser.click(`${message(root)} [data-open-thread]`);
		await browser.wait(`${is('[data-message-list="thread"]')} && ${text} === ""`);
		await browser.type(FIELD, "For the thread");
		await browser.wait(`Object.values(localStorage).some((each) => each.includes("For the thread"))`);
		await browser.reload();
		await browser.wait(`${text} === "For the thread"`);
		await page.open(at());
		await browser.wait(`${text} === "For the channel"`);
		assert.deepEqual(browser.errors, []);
	});

	it("keeps a refused message, with the reason over it", async () => {
		const { page, browser, at, give, mia, project } = await asMia();
		await give(mia, project, "participant");
		await page.open(at());
		await browser.wait(is(FIELD));
		const long = "x".repeat(MESSAGE_BYTES_MAX);
		await browser.type(FIELD, long);
		await browser.click("[data-composer-send]");
		await browser.wait(`document.querySelector("[data-composer]").innerText.includes("This message is too long.")`);
		assert.equal(await browser.evaluate(`document.querySelector('${FIELD}').innerText.trim().length`), long.length);
		assert.equal(await browser.evaluate(is(message(1))), false);
		assert.deepEqual(browser.errors, []);
	});

	it("keeps the message of someone who may not start work, and says what they need", async () => {
		const { page, browser, at, give, mia, project, makeHandle } = await asMia();
		await give(mia, project, "participant");
		await makeHandle("builder", project);
		await page.open(at());
		await ask(browser, "builder", "ship it");
		await browser.wait(
			`document.querySelector("[data-composer]").innerText.includes("You need Editor in this project to start work.")`,
		);
		assert.match(
			await browser.evaluate<string>(`document.querySelector('${FIELD}').innerText`),
			/builder[^]*ship it/,
		);
		assert.equal(await browser.evaluate(is(message(1))), false);
		assert.deepEqual(browser.errors, []);
	});

	it("is there in a Global channel for who may write in a project and only read in Global, however they come", async () => {
		const { page, browser, home, give, mia, things, pi, project, makeChannel } = await asMia();
		const lobby = await makeChannel("lobby", pi);
		await give(mia, project, "editor");
		await give(mia, pi, "viewer");
		const there = `${is(FIELD)} && ${is(`${rowOf(lobby)}[aria-current="page"]`)} && location.pathname.endsWith("/${project}/t/${lobby}")`;
		await page.open(home);
		await browser.click(rowOf(lobby));
		await browser.wait(there);
		for (const place of [project, pi]) {
			await page.open(`/at/w/${place}/t/${lobby}?app=pi.coding.app`);
			await browser.wait(there);
		}
		// Once Global gives them all that the project does, it is home.
		await give(mia, pi, "editor");
		await browser.wait(`${is(FIELD)} && location.pathname.endsWith("/w/${pi}/t/${lobby}")`);
		await browser.wait(is(`${rowOf(lobby)}[aria-current="page"]`));
		await things.unsetRole({ workspace: pi, party: { kind: "person", person: mia.person } }, context);
		assert.deepEqual(browser.errors, []);
	});

	it("offers a Global channel the projects its writer may start work in, and says what is wrong with any other", async () => {
		const { page, browser, give, mia, things, pi, project, makeProject, makeChannel, makeHandle } = await asMia();
		const lobby = await makeChannel("lobby", pi);
		await makeHandle("builder", pi);
		await makeProject("Payroll");
		await give(mia, await makeProject("Warehouse"), "editor");
		await give(mia, project, "editor");
		await give(mia, pi, "participant");
		await page.open(`/at/w/${pi}/t/${lobby}?app=pi.coding.app`);
		const says = (words: string) =>
			browser.wait(`document.querySelector("[data-starts-in]")?.innerText === ${JSON.stringify(words)}`);
		/** Names what is alone to have `name`. */
		const name = async (name: string, kind: string) => {
			await browser.type(FIELD, `@${name}`);
			await browser.wait(is(`[data-suggestion-group="${kind}"] [role="option"]`));
			await browser.wait(SETTLED);
			await browser.enter();
			await browser.wait(isNot("[data-suggestions]"));
		};
		await browser.wait(is(FIELD));
		await browser.type(FIELD, "@");
		await browser.wait(is('[data-suggestion-group="regolith.channels.project"]'));
		await browser.wait(SETTLED);
		const offered = new Map(await browser.evaluate<[string, string[]][]>(OFFERED));
		assert.deepEqual(offered.get("regolith.channels.project")?.toSorted(), ["Warehouse", "Webshop"]);
		await page.open(`/at/w/${pi}/t/${lobby}?app=pi.coding.app`);
		await browser.wait(`document.querySelector('${FIELD}')?.innerText.trim() === "@"`);
		await browser.type(FIELD, "builder");
		await browser.wait(is(`[data-suggestion-group="${HandleKind.name}"] [role="option"]`));
		await browser.wait(SETTLED);
		await browser.enter();
		await says("Name the project to work in as well, with @. Everyone in this Pi can read its name here.");
		await name("Payroll", "pi.mentions.workspace");
		await says("You need Editor in Payroll to start work there.");
		await name("Webshop", "regolith.channels.project");
		await says("Name one project alone: the work starts in it.");
		await things.unsetRole({ workspace: pi, party: { kind: "person", person: mia.person } }, context);
		assert.deepEqual(browser.errors, []);
	});

	it("is not there for a reader, who is told so", async () => {
		const { page, browser, at, give, mia, project, say } = await asMia();
		await give(mia, project, "viewer");
		await say("One");
		await page.open(at());
		await browser.wait(is(message(1)));
		assert.equal(await browser.evaluate(isNot(FIELD)), true);
		assert.ok(
			await browser.evaluate(`document.body.innerText.includes("You can read this channel, but not write in it.")`),
		);
		assert.deepEqual(browser.errors, []);
	});
});

describe("reading a thread", () => {
	it("clears the dot when all that is new is in it, and leaves it when something else is new", async () => {
		const { page, browser, at, give, mia, project, channel, say } = await asMia();
		await give(mia, project, "participant");
		const root = await say("One");
		await page.open(at());
		await browser.wait(`${is(rowOf(channel))} && ${is(message(root))}`);
		await browser.wait(`!(${dotted(channel)})`);
		await browser.click(`${message(root)} [data-open-thread]`);
		await browser.wait(is('[data-message-list="thread"]'));
		const reply = await say("Only here", { root });
		await browser.wait(`${inView(reply)} && !(${dotted(channel)})`);
		await say("At the top level");
		await browser.wait(dotted(channel));
		const last = await say("Here again", { root });
		await browser.wait(inView(last));
		assert.equal(await browser.evaluate(dotted(channel)), true);
		await browser.click("[data-leave-thread]");
		await browser.wait(`!(${dotted(channel)})`);
		assert.deepEqual(browser.errors, []);
	});
});
