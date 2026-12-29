// How the buttons under an answer look, what they ask, what an agent declares and what agents post, at both widths, light
// and dark: the pictures are for a person.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	SHOTS,
	type Viewport,
} from "@earendil-works/pi-roam/v1/testing";
import type { AnswerSpot } from "../contract.ts";
import { ChannelStore } from "../store.ts";
import { told } from "../telling.ts";
import { is, message } from "./page.ts";
import { PLUGINS, world } from "./world.ts";

let page: OpenedPage | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

const LOOKS = [
	["desktop", DESKTOP, "light"],
	["phone", PHONE, "light"],
	["desktop-dark", DESKTOP, "dark"],
] as readonly (readonly [string, Viewport, "light" | "dark"])[];

const LONG = Array.from(
	{ length: 14 },
	(_, at) =>
		`${at + 1}. Look at the ${["filter", "list", "test"][at % 3]} again, and say what you would change in it.`,
).join("\n");
const own = (label: string, text: string) => ({ label, text, handle: "", handleName: "" });
const DETAILS = `The nightly import runs again, **after three days**.

It stopped at a row without a label. The rest is in the log.`;

for (const [name, viewport, colorScheme] of LOOKS)
	it(`shows the buttons under an answer, and what agents say: ${name}`, async () => {
		const tall = { ...viewport, height: 1300 };
		page = await openPage({ plugins: PLUGINS, as: owner, viewport: tall, colorScheme }, context);
		const { browser, server } = page;
		const { by, project, channel, makeHandle, asServer } = await world(server, page.as);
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
		await browser.screenshot(`${SHOTS}/buttons-${name}.png`);
		await browser.click(open("2"));
		await browser.wait(is('[data-action-question="2"]'));
		await browser.settled('[data-action-question="2"]');
		await browser.screenshot(`${SHOTS}/question-long-${name}.png`);
		await browser.click("[data-things-confirm-cancel]");
		await browser.wait(`!(${is('[data-action-question="2"]')})`);
		await browser.click(open("3"));
		await browser.settled('[data-action-question="3"]');
		await browser.screenshot(`${SHOTS}/question-start-${name}.png`);
		assert.deepEqual(browser.errors, []);
	});
