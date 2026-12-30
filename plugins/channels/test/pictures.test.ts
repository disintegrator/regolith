// What a channel looks like: its messages, a thread with answers and buttons, the cards, a handle's settings.
//
// The normal run opens each scene once, at a phone's width, where it holds what a picture can't be trusted to show:
// nothing scrolls sideways, and the field to write in is inside the window. The pictures are for a person, and are taken
// only when asked for, on a desktop too, light and dark:
//
//    PICTURES=/tmp/channels node --import @earendil-works/pi-roam/v1/testing/register --test plugins/channels/test/pictures.test.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { mentionPart, PartyMention } from "@earendil-works/pi-roam/v1/mentions";
import { makeWorkspace, setRowFacts, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, ids, type OpenedPage, owner, person, PHONE, type Viewport } from "@earendil-works/pi-roam/v1/testing";
import { type AnswerSpot, ChannelKind, HandleKind, HandleMention, type Standing } from "../contract.ts";
import { ChannelStore, lineOf } from "../store.ts";
import { told } from "../telling.ts";
import { FIELD, GROUP, is, isNot, LIST, message } from "./page.ts";
import { picture, PICTURES, sharedPage } from "./shared-page.ts";

/** Pictures show all of a scene at once. */
const TALL = 1900;

type Look = readonly [name: string, viewport: Viewport, opened: ReturnType<typeof sharedPage>];
const look = (name: string, of: Viewport, colorScheme: "light" | "dark"): Look => {
	const viewport = PICTURES === undefined ? of : { ...of, height: TALL };
	return [name, viewport, sharedPage({ as: owner, viewport, colorScheme })];
};
const LOOKS: readonly Look[] = [
	look("phone", PHONE, "light"),
	...(PICTURES === undefined ? [] : [look("desktop", DESKTOP, "light"), look("desktop-dark", DESKTOP, "dark")]),
];

/** What of the page can be scrolled sideways, but for code and tables, which scroll in a box of their own. */
const SIDEWAYS = `[document.documentElement, ...document.querySelectorAll('[data-channel-view], [data-channel-view] *, [data-action-question] *')]
	.filter((each) => each.scrollWidth > each.clientWidth + 1 && ["auto", "scroll"].includes(getComputedStyle(each).overflowX))
	.filter((each) => each.querySelector("pre, table") === null)
	.map((each) => each.outerHTML.slice(0, 200))`;
const FIELD_IN_WINDOW = `(() => {
	const field = document.querySelector('${FIELD}');
	if (field === null) return true;
	const { top, bottom } = field.getBoundingClientRect();
	return top >= 0 && bottom <= innerHeight;
})()`;
/** Holds what must be true of every scene, and takes its picture if they are asked for. */
async function shot(browser: OpenedPage["browser"], name: string): Promise<void> {
	assert.deepEqual(await browser.evaluate(SIDEWAYS), [], `${name} scrolls sideways`);
	assert.equal(await browser.evaluate(FIELD_IN_WINDOW), true, `the field of ${name}`);
	await picture(browser, name);
}

for (const [name, viewport, opened] of LOOKS)
	it(`shows a channel, a thread, an empty channel and the group: ${name}`, async () => {
		const { page, browser, project, channel, say, makeChannel } = await opened();
		const anna = await person(page.server, { name: "Anna Lindqvist", in: [project] }, context);
		const ben = await person(page.server, { name: "Ben" }, context);
		const empty = await makeChannel("random", project);
		const release = await makeChannel("release-notes-for-the-autumn-campaign", project);
		await say("The label filter drops archived sessions. Is that on purpose?", { as: anna });
		const root = await say(
			"I don't think so. The old list kept them, and the release notes say nothing about it.\n\nLet's keep them.",
			{ as: ben },
		);
		await say(
			[
				mentionPart(PartyMention, { kind: "person", person: anna.person }, "Anna Lindqvist"),
				" can you check what the customers in Bergen saw? The address was https://shop.example.com/orders/2026/december/29/a-very-long-path-without-a-break-in-it-anywhere",
			],
			{ root, as: ben },
		);
		await say("On it.", { root, as: anna });
		await say("They saw the same: archived ones were gone since Tuesday.", { root, as: anna });
		await say("Good to know, thanks both.");
		await say("The notes are ready to read.", { to: release, as: anna });
		const at = (id: string) => `/at/w/${project}/t/${id}?app=pi.coding.app`;

		await page.open(at(channel));
		await browser.wait(`${is(message(root))} && ${is(FIELD)}`);
		if (viewport.phone) {
			await shot(browser, `channel-${name}`);
			await browser.click("[data-title-bar] button");
			await browser.settled(GROUP);
			await shot(browser, `group-${name}`);
			await browser.back();
			await browser.wait(`!document.querySelector('${GROUP}').checkVisibility({ visibilityProperty: true })`);
		} else await shot(browser, `channel-and-group-${name}`);
		await browser.click(`${message(root)} [data-open-thread]`);
		await browser.wait(`${is(`${LIST}[data-message-list="thread"]`)} && ${is(FIELD)}`);
		await shot(browser, `thread-${name}`);
		await page.open(at(empty));
		await browser.wait(`document.body.innerText.includes("Nothing here yet") && ${is(FIELD)}`);
		assert.equal(await browser.evaluate(isNot(`${LIST} [data-message]`)), true);
		await shot(browser, `empty-${name}`);
		assert.deepEqual(browser.errors, []);
	});

for (const [name, , opened] of LOOKS)
	it(`shows a handle's settings and the handles after @: ${name}`, async () => {
		const { page, browser, pi, project, channel, makeModels, makeHandle } = await opened();
		await makeModels(project);
		const builder = await makeHandle("builder", project, {
			instructions: "You fix bugs in the webshop. Read the code around a change first, and add a test for each fix.",
		});
		await makeHandle("reviewer", pi);
		await page.open(`/at/w/${project}/t/${builder}?app=pi.coding.app`);
		await browser.wait(is("[data-handle-instructions]"));
		// Who may change it, which configuration doesn't show by itself.
		await browser.wait('document.body.innerText.includes("People with access")');
		await shot(browser, `handle-settings-${name}`);
		await page.open(`/at/w/${project}/t/${channel}?app=pi.coding.app`);
		await browser.wait(is(FIELD));
		await browser.type(FIELD, "@");
		await browser.wait(is(`[data-suggestion-group="${HandleKind.name}"]`));
		await browser.settled("[data-suggestions]");
		await shot(browser, `at-list-${name}`);
		assert.deepEqual(browser.errors, []);
	});

type Work = {
	readonly words: string;
	readonly standing: Standing;
	readonly reason?: string;
};
const MINUTE = 60_000;
/** A run of each standing. For one at work the reason holds its open questions and the time it wakes (`reasonOf`). */
const RUNS: readonly Work[] = [
	{ words: "make the header sticky on phones", standing: "starting" },
	{ words: "find out why checkout is slow", standing: "working", reason: "2 0" },
	{ words: "update the price list", standing: "working", reason: `0 ${Date.now() + MINUTE / 2}` },
	{ words: "check the import again tonight", standing: "working", reason: `0 ${Date.now() + 90 * MINUTE}` },
	{ words: "ship the label filter", standing: "needs-you", reason: "1 0" },
	{ words: "fix the broken image links", standing: "settled" },
	{ words: "translate the footer", standing: "failed", reason: "no_model" },
	{ words: "remove the old banner", standing: "stopped", reason: "archived" },
	{ words: "write the release notes", standing: "could-not-start", reason: "interrupted" },
	{ words: "try the new font", standing: "gone" },
];

for (const [name, viewport, opened] of LOOKS)
	it(`shows a thread's work at every standing: ${name}`, async () => {
		const { page, browser, by, project, channel, makeChannel, makeModels, makeHandle, asServer } = await opened();
		const model = { provider: await makeModels(project), model: ids.model("faux-1"), thinking: "off" } as const;
		const handle = await makeHandle("builder", project, { model });
		const news = await makeChannel("news", project);
		const person = { person: by.person, name: by.name };
		await asServer(async (ctx) => {
			const store = await ctx.get(ChannelStore, {});
			const things = await ctx.get(Things, {});
			const maker = { kind: "person", person: by.person } as const;
			for (const { words, standing, reason = "" } of RUNS) {
				const said = {
					channel,
					root: 0,
					author: { kind: "person", ...person },
					kind: "said",
					parts: [words],
					audience: "everyone",
					answer: null,
				} as const;
				const beginning = { handle, handleName: "builder", startedBy: person, cap: 100 };
				const begun = await store.begin({ message: { ...said, parts: [...said.parts] }, beginning }, ctx);
				assert.ok(begun.kind === "begun");
				const run = { channel, root: begun.n };
				if (standing === "starting") continue;
				if (standing === "could-not-start") {
					await store.couldNotStart({ ...run, reason }, ctx);
					continue;
				}
				const made = await makeWorkspace(
					things,
					SessionWorkspace,
					{ workspace: project, name: words, input: { model }, by: maker },
					ctx,
				);
				const session = sessionOf(made.workspace);
				await store.link({ ...run, session }, ctx);
				await store.delivered({ ...run, n: begun.n }, ctx);
				if (standing === "gone") await store.forget({ session }, ctx);
				else await store.stand({ session, standing, reason, told: 0 }, ctx);
			}
			// The sidebar shows both marks: work that waits for a person here, and something new in the other channel.
			const rows = [
				{ row: channel, summary: { newest: RUNS.length, needsYou: 1 } },
				{ row: news, summary: { newest: 1, needsYou: 0 } },
			];
			for (const row of rows) await setRowFacts(things, ChannelKind, row, ctx);
		});
		await page.open(`/at/w/${project}/t/${channel}?app=pi.coding.app`);
		await browser.wait(`document.querySelectorAll("[data-run]").length === ${RUNS.length}`);
		await browser.wait(`document.querySelectorAll('[data-run-session="ready"]').length === ${RUNS.length - 3}`);
		assert.deepEqual(
			await browser.evaluate(
				`[...document.querySelectorAll("[data-run]")].map((each) => each.getAttribute("data-run"))`,
			),
			RUNS.map(({ standing }) => standing),
		);
		await shot(browser, `cards-${name}`);
		if (viewport.phone) {
			await browser.click("[data-title-bar] button");
			await browser.wait(`document.querySelector("${GROUP}").getBoundingClientRect().left >= 0`);
		}
		await browser.wait(is(`${GROUP} [data-needs-you]`));
		await shot(browser, `needs-you-${name}`);
		assert.deepEqual(browser.errors, []);
	});

const ANSWER = `The filter keeps every row with the label now, also those that have **several**.

## What was wrong

\`matches\` stopped at the first label:

\`\`\`ts
export const matches = (row: Row, label: string) => row.labels[0] === label;
\`\`\`

| Rows | Before | Now |
| --- | --- | --- |
| one label | shown | shown |
| several | often missing | shown |

- a test for rows with several labels
- none of the other filters had this`;

for (const [name, viewport, opened] of LOOKS)
	it(`shows a thread with answers, and what went wrong in it: ${name}`, async () => {
		const { page, browser, by, project, channel, say, asServer } = await opened();
		const person = { person: by.person, name: by.name };
		await asServer(async (ctx) => {
			const store = await ctx.get(ChannelStore, {});
			const things = await ctx.get(Things, {});
			const maker = { kind: "person", person: by.person } as const;
			const inside = { workspace: project, name: "Label filter", input: {}, by: maker };
			const session = sessionOf((await makeWorkspace(things, SessionWorkspace, inside, ctx)).workspace);
			const said = { channel, audience: "everyone" as const, answer: null };
			const message = { ...said, root: 0, kind: "said" as const, parts: ["the label filter drops rows"] };
			await store.begin(
				{
					message: { ...message, author: { kind: "person", ...person } },
					beginning: { handle: "h1", handleName: "builder", startedBy: person, cap: 5 },
				},
				ctx,
			);
			await store.link({ channel, root: 1, session }, ctx);
			await store.delivered({ channel, root: 1, n: 1 }, ctx);
			await store.stand({ session, standing: "settled", reason: "", told: 0 }, ctx);
			const spot = { session, conversation: "1" as AnswerSpot["conversation"], entry: 4 };
			const answer = {
				channel,
				root: 1,
				author: { kind: "agent" as const, session, handle: "builder" },
				kind: "answer" as const,
				parts: [ANSWER],
				audience: "details" as const,
				answer: spot,
			};
			await store.add(answer, ctx);
			await store.add({ channel, root: 1, ...lineOf({ about: "failed", reason: "model_error" }) }, ctx);
			await store.add({ ...answer, parts: [] }, ctx);
			await store.add({ channel, root: 1, ...lineOf({ about: "stopped", reason: "aborted" }) }, ctx);
			const missed = { about: "undelivered", reason: "archived", n: 1, name: "Anna" } as const;
			await store.add({ channel, root: 1, ...lineOf(missed) }, ctx);
			await store.add({ ...answer, kind: "cut-answer", audience: "everyone" }, ctx);
		});
		await say("nice, thanks!", { root: 1 });
		await page.open(`/at/w/${project}/t/${channel}/-/1/1?app=pi.coding.app`);
		await browser.wait(`document.querySelectorAll("[data-answer-link]").length === 3`);
		await browser.wait(`${is(FIELD)} && ${is('[data-reply-to="session"]')}`);
		// Filling the handle in opens no keyboard on a phone.
		const focused = await browser.evaluate(`document.activeElement?.closest("[data-composer]") != null`);
		assert.equal(focused, viewport.phone !== true);
		await shot(browser, `answers-${name}`);
		await browser.click("[data-answer-fold]");
		await browser.wait(is('[data-answer-fold][aria-expanded="true"]'));
		await shot(browser, `answers-unfolded-${name}`);
		await page.open(`/at/w/${project}/t/${channel}/-/~settings?app=pi.coding.app`);
		await browser.wait(`document.querySelector("[data-channel-answers]")?.innerText.includes("First paragraph")`);
		await shot(browser, `settings-${name}`);
		assert.deepEqual(browser.errors, []);
	});

for (const [name, , opened] of LOOKS)
	it(`shows three people and two agents in one thread: ${name}`, async () => {
		const { page, browser, by, project, channel, makeHandle, say, at, asServer } = await opened();
		const anna = await person(page.server, { name: "Anna Lindqvist" }, context);
		const ben = await person(page.server, { name: "Benjamin Fernández del Río-Lindström" }, context);
		const builder = await makeHandle("builder", project);
		const handle = mentionPart(HandleMention, { workspace: project, thing: builder }, "builder");
		const topic = "which project are you in, and where is it?";
		const root = 1;
		await asServer(async (ctx) => {
			const store = await ctx.get(ChannelStore, {});
			const things = await ctx.get(Things, {});
			const maker = { kind: "person", person: by.person } as const;
			const inside = { workspace: project, input: {}, by: maker };
			const session = sessionOf(
				(await makeWorkspace(things, SessionWorkspace, { ...inside, name: topic }, ctx)).workspace,
			);
			const startedBy = { person: by.person, name: by.name };
			const said = { channel, kind: "said" as const, audience: "everyone" as const, answer: null };
			await store.begin(
				{
					message: { ...said, root: 0, author: { ...maker, ...startedBy }, parts: [handle, ` ${topic}`] },
					beginning: { handle: builder, handleName: "builder", startedBy, cap: 5 },
				},
				ctx,
			);
			await store.link({ channel, root, session }, ctx);
			await store.delivered({ channel, root, n: root }, ctx);
			await store.stand({ session, standing: "settled", reason: "", told: 0 }, ctx);
			const author = { kind: "agent" as const, session, handle: "builder" };
			await store.add(
				{
					...said,
					root,
					author,
					kind: "answer",
					answer: { session, conversation: "1" as AnswerSpot["conversation"], entry: 4 },
					parts: [
						"I'm in **Webshop** at `/home/anna/sites/webshop/clients/autumn-campaign/orders`. It has the changes to the label filter.",
					],
				},
				ctx,
			);
			await say("Good. Does that include the fix for archived orders?", { root, as: anna });
			await say("The old list kept them.", { root, as: anna });
			const review = await makeWorkspace(things, SessionWorkspace, { ...inside, name: "Review the filter" }, ctx);
			const reviewer = { kind: "agent" as const, session: sessionOf(review.workspace), handle: "reviewer" };
			await store.add(
				{
					...said,
					root,
					author: reviewer,
					parts: ["Yes, the filter keeps archived orders. I checked it in `orders/filter.ts`."],
				},
				ctx,
			);
			await say("Can we keep that in the release notes?", { root, as: ben });
			await say("Just added it.", { root });
			await say("Thanks for checking!", { root });
		});
		await page.open(at("/-/1/1"));
		await browser.wait(`${is(message(8))} && ${is("[data-post-link]")} && ${is('[data-reply-to="session"]')}`);
		await shot(browser, `team-${name}`);
		assert.deepEqual(browser.errors, []);
	});

const LONG = Array.from(
	{ length: 14 },
	(_, at) =>
		`${at + 1}. Look at the ${["filter", "list", "test"][at % 3]} again, and say what you would change in it.`,
).join("\n");
const own = (label: string, text: string) => ({ label, text, handle: "", handleName: "" });
const DETAILS = `The nightly import runs again, **after three days**.

It stopped at a row without a label. The rest is in the log.`;

for (const [name, , opened] of LOOKS)
	it(`shows the buttons under an answer, and what agents say: ${name}`, async () => {
		const { page, browser, by, project, channel, makeHandle, asServer } = await opened();
		const reviewer = await makeHandle("reviewer", project);
		const person = { person: by.person, name: by.name };
		await asServer(async (ctx) => {
			const store = await ctx.get(ChannelStore, {});
			const things = await ctx.get(Things, {});
			const maker = { kind: "person", person: by.person } as const;
			const inside = { workspace: project, name: "Label filter", input: {}, by: maker };
			const session = sessionOf((await makeWorkspace(things, SessionWorkspace, inside, ctx)).workspace);
			const said = { channel, kind: "said" as const, audience: "everyone" as const, answer: null };
			const mine = { ...said, author: { kind: "person" as const, ...person } };
			const beginning = { handle: "h1", handleName: "builder", startedBy: person, cap: 5 };
			await store.begin({ message: { ...mine, root: 0, parts: ["fix the label filter"] }, beginning }, ctx);
			await store.link({ channel, root: 1, session }, ctx);
			await store.delivered({ channel, root: 1, n: 1 }, ctx);
			const settle = async (entry: number, text: string) => {
				const conversation = "1" as AnswerSpot["conversation"];
				const post = told({ conversation, entry, text }, { session, handle: "builder", form: "folded" });
				const posts = [{ entry, post }];
				const end = { standing: "settled" as const, reason: "", told: 0, answeredUpTo: entry, newest: entry };
				assert.ok(await store.conclude({ session, ...end, takenUp: 0, posts }, ctx));
			};
			await store.offer(
				{ session, offered: [own("Add a test", "Add a test for it."), own("Leave it", "Leave it as it is.")] },
				ctx,
			);
			await settle(5, "The filter is fixed. A test is missing.");
			const pressed = { channel, n: 2, id: "1" };
			// Pressed: this one began a thread of its own, and what a press said shows in this one.
			const other = { ...beginning, handle: reviewer, handleName: "reviewer" };
			await store.begin({ message: { ...mine, root: 0, parts: ["Review it."], pressed }, beginning: other }, ctx);
			await store.add({ ...mine, root: 1, parts: ["Add a test for it."], pressed }, ctx);
			await store.stand({ session, standing: "working", reason: "0 0", told: 0 }, ctx);
			await store.offer(
				{
					session,
					offered: [
						own("Ship it", "Ship it now,\nand tell *everyone* in @news."),
						own("Look again at everything you changed so far", LONG),
						{
							label: "Ask for a review of this change",
							text: "Review it.",
							handle: reviewer,
							handleName: "reviewer",
						},
						own("Undo", "Undo it."),
					],
				},
				ctx,
			);
			await store.declare(
				{ session, running: "the nightly import, until about 4:00", waitingFor: "a word from Anna" },
				ctx,
			);
			await settle(7, "There is a test now, and it passes.");
			const agent = { ...said, author: { kind: "agent" as const, session, handle: "builder" }, root: 1 };
			await store.add({ ...agent, parts: [DETAILS], audience: "details" }, ctx);
			await store.add({ ...agent, parts: ["Import locked until 4:00, use `import_v2`."], audience: "agents" }, ctx);
			await store.add(
				{ ...agent, author: { ...agent.author, handle: "" }, parts: ["I am done with the footer."] },
				ctx,
			);
		});
		await page.open(`/at/w/${project}/t/${channel}/-/1/1?app=pi.coding.app`);
		const open = (id: string) => `${message(5)} [data-action="${id}"] button`;
		await browser.wait(
			`document.querySelectorAll('${message(5)} [data-action] button:not(:disabled):not([data-disabled])').length === 4`,
		);
		await browser.wait(`document.querySelectorAll("[data-post-link]").length === 3`);
		await shot(browser, `buttons-${name}`);
		await browser.click(open("2"));
		await browser.wait(is('[data-action-question="2"]'));
		await browser.settled('[data-action-question="2"]');
		await shot(browser, `question-long-${name}`);
		await browser.click("[data-things-confirm-cancel]");
		await browser.wait(`!(${is('[data-action-question="2"]')})`);
		await browser.click(open("3"));
		await browser.settled('[data-action-question="3"]');
		await shot(browser, `question-start-${name}`);
		assert.deepEqual(browser.errors, []);
	});
