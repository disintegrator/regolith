// How handles and a thread's work look at both widths, light and dark: the pictures are for a person.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, setRowFacts, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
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
import { ChannelKind, HandleKind, type Standing } from "../contract.ts";
import { ChannelStore } from "../store.ts";
import { FIELD, GROUP, is } from "./page.ts";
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
		// Who may change it, which configuration doesn't show by itself.
		await browser.wait('document.body.innerText.includes("People with access")');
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

type Look = {
	readonly words: string;
	readonly standing: Standing;
	readonly reason?: string;
};
const MINUTE = 60_000;
/** A run of each standing. For one at work the reason holds its open questions and the time it wakes (`reasonOf`). */
const RUNS: readonly Look[] = [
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

for (const [name, viewport, colorScheme] of LOOKS)
	it(`shows a thread's work at every standing: ${name}`, async () => {
		// Tall enough for all of them at once.
		const tall = { ...viewport, height: 1900 };
		page = await openPage({ plugins: PLUGINS, as: owner, viewport: tall, colorScheme }, context);
		const { browser, server } = page;
		const { by, project, channel, makeChannel, makeModels, makeHandle, asServer } = await world(server, page.as);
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
		await browser.screenshot(`${SHOTS}/cards-${name}.png`);
		if (viewport.phone) {
			await browser.click("[data-title-bar] button");
			await browser.wait(`document.querySelector("${GROUP}").getBoundingClientRect().left >= 0`);
		}
		await browser.wait(is(`${GROUP} [data-needs-you]`));
		await browser.screenshot(`${SHOTS}/needs-you-${name}.png`);
		assert.deepEqual(browser.errors, []);
	});
