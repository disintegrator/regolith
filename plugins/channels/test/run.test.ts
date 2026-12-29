// A run as people see it, in the whole app with real sessions: the card beside the work itself, and the message in the
// session's transcript.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	ids,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	SHOTS,
	type Viewport,
} from "@earendil-works/pi-roam/v1/testing";
import { MessageEntry } from "../contract.ts";
import { is } from "./page.ts";
import { PLUGINS, world } from "./world.ts";

let page: OpenedPage | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

async function opened(viewport: Viewport = DESKTOP) {
	page = await openPage({ plugins: PLUGINS, as: owner, viewport }, context);
	const made = await world(page.server, page.as);
	assert.deepEqual(page.server.errors, []);
	const at = (piece = "") => `/at/w/${made.project}/t/${made.channel}${piece}?app=pi.coding.app`;
	return { page, browser: page.browser, at, ...made };
}

for (const [name, viewport] of [
	["desktop", DESKTOP],
	["phone", PHONE],
] as const)
	it(`shows the message in its session as its author wrote it, with a way back to it: ${name}`, async () => {
		const { page, browser, by, project, channel, makeModels, say, asServer } = await opened(viewport);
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
