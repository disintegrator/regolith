// How a channel looks at both widths, light and dark: the pictures are for a person, and what must hold at every width
// is asserted: nothing scrolls sideways and the composer is there to write in.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { mentionPart, PartyMention } from "@earendil-works/pi-roam/v1/mentions";
import {
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	person,
	PHONE,
	SHOTS,
	type Viewport,
} from "@earendil-works/pi-roam/v1/testing";
import { FIELD, GROUP, is, isNot, LIST, message } from "./page.ts";
import { PLUGINS, world } from "./world.ts";

let page: OpenedPage | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

const SETTLED = "Promise.all(document.getAnimations().map((each) => each.finished.catch(() => {})))";

for (const [name, viewport, colorScheme] of [
	["desktop", DESKTOP, "light"],
	["phone", PHONE, "light"],
	["desktop-dark", DESKTOP, "dark"],
] as readonly (readonly [string, Viewport, "light" | "dark"])[])
	it(`shows a channel, a thread, an empty channel and the group: ${name}`, async () => {
		page = await openPage({ plugins: PLUGINS, as: owner, viewport, colorScheme }, context);
		const { browser, server } = page;
		const { project, channel, say, makeChannel } = await world(server, page.as);
		const anna = await person(server, { name: "Anna Lindqvist", in: [project] }, context);
		const ben = await person(server, { name: "Ben" }, context);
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
		const shot = async (what: string) => {
			await browser.evaluate(SETTLED);
			const sideways = `[document.documentElement, ...document.querySelectorAll('[data-channel-view], [data-channel-view] *')]
				.filter((each) => each.scrollWidth > each.clientWidth + 1 && getComputedStyle(each).overflowX !== "visible" && getComputedStyle(each).overflowX !== "hidden" && getComputedStyle(each).overflowX !== "clip")
				.map((each) => each.className)`;
			assert.deepEqual(await browser.evaluate(sideways), [], `${what} scrolls sideways`);
			await browser.screenshot(`${SHOTS}/${what}-${name}.png`);
		};
		const fieldInWindow = `(() => {
			const { top, bottom } = document.querySelector('${FIELD}').getBoundingClientRect();
			return top >= 0 && bottom <= innerHeight;
		})()`;
		const at = (id: string) => `/at/w/${project}/t/${id}?app=pi.coding.app`;

		await page.open(at(channel));
		await browser.wait(`${is(message(root))} && ${is(FIELD)}`);
		assert.equal(await browser.evaluate(fieldInWindow), true);
		if (viewport.phone) {
			await shot("channel");
			await browser.click("[data-title-bar] button");
			await browser.settled(GROUP);
			await shot("group");
			await browser.back();
			await browser.wait(`!document.querySelector('${GROUP}').checkVisibility({ visibilityProperty: true })`);
		} else await shot("channel-and-group");
		await browser.click(`${message(root)} [data-open-thread]`);
		await browser.wait(`${is(`${LIST}[data-message-list="thread"]`)} && ${is(FIELD)}`);
		assert.equal(await browser.evaluate(fieldInWindow), true);
		await shot("thread");
		await page.open(at(empty));
		await browser.wait(`document.body.innerText.includes("Nothing here yet") && ${is(FIELD)}`);
		assert.equal(await browser.evaluate(isNot(`${LIST} [data-message]`)), true);
		await shot("empty");
		assert.deepEqual(browser.errors, []);
	});
