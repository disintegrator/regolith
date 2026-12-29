// One server and one page for all cases of a file. Pi Roam gives a page test of a plugin outside its own repository a new
// server for each case, and starting one, with the page's first load, is most of what such a case takes: about 2 of its
// 2.5 seconds. Here a case gets a project and people's roles of its own instead, and all of it is removed after it, as
// production removes it. After a case that failed the next one starts anew.
import assert from "node:assert/strict";
import { after, afterEach } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	type OpenedPage,
	openPage,
	type OpenPageOptions,
	owner,
	person,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { PLUGINS, world } from "./world.ts";

type Case = Awaited<ReturnType<typeof world>> & {
	readonly page: OpenedPage;
	readonly browser: OpenedPage["browser"];
	/** The address of the case's channel, at `piece` of it. */
	readonly at: (piece?: string) => string;
};

/** The server and the page of `options` for the cases of a file: each case calls it for its own world, made by the owner. */
export function sharedPage(options: Omit<OpenPageOptions, "plugins"> & Partial<Pick<OpenPageOptions, "plugins">>) {
	let opened: Promise<OpenedPage> | undefined;
	let made: Case | undefined;
	const close = async () => {
		const page = opened;
		opened = undefined;
		made = undefined;
		await (await page)?.close(context);
	};
	after(close);
	afterEach(async (test) => {
		if (made === undefined) return;
		const { page, remove } = made;
		made = undefined;
		if ("passed" in test && !test.passed) return close();
		// What a component read and never used is told as the page goes; none of what is removed is on it any more.
		assert.deepEqual(await page.browser.leave(), []);
		await remove(await thingsStore(page.server.host, context));
	});
	return async (): Promise<Case> => {
		opened ??= openPage({ plugins: PLUGINS, ...options }, context);
		const page = await opened;
		const its = await world(page.server, await owner(page.server, context));
		const at = (piece = "") => `/at/w/${its.project}/t/${its.channel}${piece}?app=pi.coding.app`;
		assert.deepEqual(page.server.errors, []);
		made = { page, browser: page.browser, at, ...its };
		return made;
	};
}

/** Someone the owner made, without a role anywhere yet. */
export const MIA: OpenPageOptions["as"] = (server) => person(server, { name: "Mia" }, context);

/** The folder for pictures, where somebody asks for them: they are for a person, and prove nothing. */
export const { PICTURES } = process.env;

/** Every animation at its end, but for those that have none: the mark of work under way, and what follows a scroll. */
const STILL = `Promise.all(document.getAnimations()
	.filter((each) => each.timeline === document.timeline && each.effect?.getTiming().iterations !== Infinity)
	.map((each) => each.finished.catch(() => {})))`;

/** Takes the picture `name` of what `browser` shows, if pictures are asked for. */
export async function picture(browser: OpenedPage["browser"], name: string): Promise<void> {
	if (PICTURES === undefined) return;
	await browser.evaluate(STILL);
	await browser.screenshot(`${PICTURES}/${name}.png`);
}
