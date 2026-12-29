// The way between a channel's thread and its session, in the whole app: links, addresses, the pane beside a session and
// the sidebar are the Coding app's own.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, type OpenedPage, owner, person, PHONE, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { ChannelKind, HandleMention } from "../contract.ts";
import { ask, dotted, FIELD, is, isNot, message } from "./page.ts";
import { MIA, picture, sharedPage } from "./shared-page.ts";
import { card, modelOf, RUN_PLUGINS } from "./run-page.ts";

const opened = sharedPage({ plugins: RUN_PLUGINS, as: owner, viewport: DESKTOP });
const onPhone = sharedPage({ plugins: RUN_PLUGINS, as: owner, viewport: PHONE });
const asMia = sharedPage({ plugins: RUN_PLUGINS, as: MIA, viewport: DESKTOP });

/** The menu of a session's row in the sidebar, and whether it offers the session's thread. */
const THREAD_ACTION = '[data-coding-action="regolith.channels.open-thread"]';
async function openMenuOf(browser: OpenedPage["browser"], session: string) {
	const row = `[data-coding-places] [data-coding-row="${session}"]`;
	await browser.wait(is(row));
	await browser.evaluate(
		`document.querySelector('${row}').parentElement.querySelector("[data-coding-more]").setAttribute("data-menu-of", "${session}")`,
	);
	await browser.click(`[data-menu-of="${session}"]`);
	await browser.settled('[role="menu"]');
}

const LONG = Array.from({ length: 80 }, (_, at) => `Line ${at + 1} of a long answer.`).join("\n\n");
const PANE = '[data-channel-view="thread"]:not(:has([data-leave-thread]))';

for (const [name, opens] of [
	["desktop", opened],
	["phone", onPhone],
] as const)
	it(`goes from a message to its session, to the thread beside it, and back to both, a press each: ${name}`, async () => {
		const { page, browser, at, project, channel, makeModels, makeHandle, say } = await opens();
		const model = modelOf(await makeModels(project, ["The filter works.", `Shipped.\n\n${LONG}`]));
		await makeHandle("builder", project, { model });
		await page.open(at());
		await ask(browser, "builder", "fix it");
		await browser.wait(`document.querySelector('${message(1)}')?.innerText.includes("1 reply")`);
		await browser.click(`${message(1)} [data-run-session="ready"]`);
		const entry = '[data-channel-entry="1"]';
		await browser.wait(`document.querySelector('${entry} [data-to-channel]')?.innerText.includes("general")`);
		assert.match(await browser.evaluate<string>(`document.querySelector('${entry}').innerText`), /^@builder fix it/);
		await browser.settled(entry);
		await picture(browser, `entry-${name}`);
		await browser.click("[data-thread-beside]");
		await browser.wait(is(`${PANE} [data-reply-to="session"]`));
		await browser.reload();
		await browser.wait(is(`${PANE} [data-reply-to="session"]`));
		// What is read here isn't seen in the channel.
		await say("Does it?", { root: 1, as: await person(page.server, { name: "Anna" }, context) });
		await browser.wait(is(`${PANE} ${message(3)}`));
		await browser.wait(dotted(channel));
		await picture(browser, `pane-${name}`);
		await browser.type(FIELD, "ship it");
		await browser.click(`${PANE} [data-composer-send]`);
		await browser.wait(`document.querySelector('${message(5)}')?.innerText.includes("Shipped.")`);
		assert.ok(await browser.evaluate(dotted(channel)));
		await browser.click(`${PANE} [data-to-channel]`);
		await browser.wait(is("[data-leave-thread]"));
		const address = () => browser.evaluate<string>("location.pathname");
		assert.ok((await address()).endsWith(`/${project}/t/${channel}/-/1/1`), "in the project, not in the session");
		// The first answer's link opens the session at it, far above its end.
		await browser.click(`${message(2)} [data-answer-link]`);
		await browser.wait(`(() => {
			const box = document.querySelector('${entry}')?.getBoundingClientRect();
			return box !== undefined && box.top >= 0 && box.bottom <= innerHeight;
		})()`);
		assert.deepEqual(browser.errors, []);
	});

it("offers a session's thread in the menu of its row, and of no other's, and opens it in the project", async () => {
	const { page, browser, at, by, project, channel, makeModels, makeHandle, asServer } = await opened();
	const model = modelOf(await makeModels(project));
	await makeHandle("builder", project, { model });
	const other = await asServer(async (ctx) => {
		const made = {
			workspace: project,
			name: "By hand",
			input: {},
			by: { kind: "person", person: by.person } as const,
		};
		return (await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, made, ctx)).workspace;
	});
	await page.open(at());
	await ask(browser, "builder", "fix it");
	await browser.wait(is(`${card(1)} [data-run-session="ready"]`));
	const session = await browser.evaluate<string>(
		`new URL(document.querySelector('${card(1)} a').href).pathname.split("/").at(-1)`,
	);
	await openMenuOf(browser, other);
	assert.equal(await browser.evaluate(is(THREAD_ACTION)), false);
	await browser.escape();
	await browser.wait(isNot('[role="menu"]'));
	await openMenuOf(browser, session);
	await browser.settled(THREAD_ACTION);
	await picture(browser, "row-menu");
	await browser.click(THREAD_ACTION);
	await browser.wait(`${is("[data-leave-thread]")} && location.pathname.endsWith("/${project}/t/${channel}/-/1/1")`);
	// One step, although its address was put right.
	await browser.back();
	await browser.wait(is('[data-message-list="channel"]'));
	assert.deepEqual(browser.errors, []);
});

it("gives a guest of the session alone its thread, through the session, until the role goes", async () => {
	const { page, browser, by, project, channel, makeModels, makeHandle } = await asMia();
	const builder = await makeHandle("builder", project, { model: modelOf(await makeModels(project)) });
	const session = await (
		await page.server.client(by, context)
	).root(async (ctx) => {
		const held = await ctx.get(ChannelKind.contract, { workspace: project, thing: channel });
		const named = mentionPart(HandleMention, { workspace: project, thing: builder }, "builder");
		await held.post!({ root: 0, parts: [named, " fix it"], audience: "everyone" }, ctx);
		const { rows } = await until(held.runs!, (list) => list.rows[0]?.standing === "settled", ctx);
		return rows[0]!.session!;
	}, context);
	const things = await thingsStore(page.server.host, context);
	const hand = { kind: "manual" } as const;
	const guest = { workspace: session, party: { kind: "person", person: page.as.person } } as const;
	await things.setRole({ ...guest, role: "participant", source: hand, by: hand }, context);
	await page.open(`/at/w/${session}?app=pi.coding.app`);
	await browser.click("[data-thread-beside]");
	await browser.wait(is(`${PANE} [data-reply-to="session"]`));
	await browser.click(`${PANE} [data-to-channel]`);
	await browser.wait(`${is("[data-leave-thread]")} && location.pathname.endsWith("/${session}/t/${channel}/-/1/1")`);
	await browser.back();
	await browser.wait(is(`${PANE} ${message(1)}`));
	await things.unsetRole(guest, context);
	await browser.wait(`!document.body.innerText.includes("fix it")`);
	assert.deepEqual(browser.errors, []);
});
