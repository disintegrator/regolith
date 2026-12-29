// How a thread with answers looks at both widths, light and dark: the pictures are for a person.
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
import { ChannelStore, lineOf } from "../store.ts";
import { FIELD, is } from "./page.ts";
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

for (const [name, viewport, colorScheme] of LOOKS)
	it(`shows a thread with answers, and what went wrong in it: ${name}`, async () => {
		const tall = { ...viewport, height: 1500 };
		page = await openPage({ plugins: PLUGINS, as: owner, viewport: tall, colorScheme }, context);
		const { browser, server } = page;
		const { by, project, channel, say, asServer } = await world(server, page.as);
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
		await browser.screenshot(`${SHOTS}/answers-${name}.png`);
		await browser.click("[data-answer-fold]");
		await browser.wait(is('[data-answer-fold][aria-expanded="true"]'));
		await browser.screenshot(`${SHOTS}/answers-unfolded-${name}.png`);
		await page.open(`/at/w/${project}/t/${channel}/-/~settings?app=pi.coding.app`);
		await browser.wait(`document.querySelector("[data-channel-answers]")?.innerText.includes("First paragraph")`);
		await browser.screenshot(`${SHOTS}/settings-${name}.png`);
		assert.deepEqual(browser.errors, []);
	});
