// "New Channel" in a project's own menu, at a phone's width: it asks for the name, as the + of the Channels group does.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { openPage, owner, PHONE, SHOTS } from "@earendil-works/pi-roam/v1/testing";
import { ChannelKind } from "../contract.ts";
import { FIELD, GROUP, is } from "./page.ts";
import { PLUGINS, world } from "./world.ts";

it("asks for a channel's name when it is made from its project's menu", async () => {
	const page = await openPage({ plugins: PLUGINS, as: owner, viewport: PHONE }, context);
	try {
		const { browser } = page;
		const { project } = await world(page.server, page.as);
		await page.open(`/at/w/${project}?app=pi.coding.app`);
		await browser.wait(`location.pathname.startsWith("/w/")`);
		await browser.click("[data-coding-rail-open]");
		await browser.wait(`document.querySelector("${GROUP}")?.getBoundingClientRect().left >= 0`);
		await browser.click('[aria-label="Actions for Webshop"]');
		await browser.click('[data-coding-action="pi.coding.new"]');
		await browser.click(`[data-things-make="${ChannelKind.name}"]`);
		await browser.wait(is("[data-channel-name]"));
		await browser.settled("[data-sheet-frame]");
		await browser.screenshot(`${SHOTS}/new-channel-phone.png`);
		await browser.type("[data-channel-name]", "releases");
		await browser.click("[data-things-make-go]");
		await browser.wait(`${is(FIELD)} && document.querySelector("[data-title-bar]").innerText.includes("releases")`);
		assert.deepEqual(browser.errors, []);
	} finally {
		await page.close(context);
	}
});
