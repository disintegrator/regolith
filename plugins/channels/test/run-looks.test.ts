// How handles and a thread's work look at both widths, light and dark: the pictures are for a person.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	SHOTS,
	type Viewport,
} from "@earendil-works/pi-roam/v1/testing";
import { HandleKind } from "../contract.ts";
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
const STILL = "Promise.all(document.getAnimations().map((each) => each.finished.catch(() => {})))";

for (const [name, viewport, colorScheme] of LOOKS)
	it(`shows a handle's settings and the handles after @: ${name}`, async () => {
		page = await openPage({ plugins: PLUGINS, as: owner, viewport, colorScheme }, context);
		const { browser, server } = page;
		const { pi, project, channel, makeModels, makeHandle } = await world(server, page.as);
		await makeModels(project);
		const builder = await makeHandle("builder", project, {
			instructions: "You fix bugs in the webshop. Read the code around a change first, and add a test for each fix.",
		});
		await makeHandle("reviewer", pi);
		await page.open(`/at/w/${project}/t/${builder}?app=pi.coding.app`);
		await browser.wait(is("[data-handle-instructions]"));
		await browser.evaluate(STILL);
		await browser.screenshot(`${SHOTS}/handle-settings-${name}.png`);
		await page.open(`/at/w/${project}/t/${channel}?app=pi.coding.app`);
		await browser.wait(is(FIELD));
		await browser.type(FIELD, "@");
		await browser.wait(is(`[data-suggestion-group="${HandleKind.name}"]`));
		await browser.settled("[data-suggestions]");
		await browser.screenshot(`${SHOTS}/at-list-${name}.png`);
		assert.deepEqual(browser.errors, []);
	});
