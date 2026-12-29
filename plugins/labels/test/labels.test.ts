// Labels in the whole app: a session labelled from its row's menu, listed under its label and dotted, the label changed
// and deleted. In a real browser, on a real Pi with this plugin.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, MyMarks, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	SHOTS,
	thingsStore,
	type Viewport,
} from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { type Label, Labelled, Labels, SessionLabels } from "../contract.ts";

const REPOSITORY = await pluginRepository("labels");

let page: OpenedPage | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

/** The coding app with two sessions, Alpha and Beta. */
async function opened(viewport: Viewport, colorScheme: "light" | "dark" = "light") {
	page = await openPage({ plugins: [REPOSITORY], as: owner, viewport, colorScheme }, context);
	const { server, as, browser } = page;
	const things = await thingsStore(server.host, context);
	const make = (name: string): Promise<WorkspaceId> =>
		things.makeWorkspace(
			{
				kind: SessionWorkspace.name,
				workspace: things.pi,
				name,
				input: {},
				by: { kind: "person", person: as.person },
			},
			context,
		);
	const alpha = await make("Alpha");
	const beta = await make("Beta");
	await page.open("/?app=pi.coding.app");
	// A plugin that didn't build is left out, and each wait for it would run to the test's timeout.
	assert.deepEqual(server.errors, []);
	return { page, browser, make, alpha, beta };
}

type Opened = Awaited<ReturnType<typeof opened>>;

const row = (session: WorkspaceId) => `[data-coding-places] [data-coding-row="${session}"]`;
const grouped = (label: string, session: WorkspaceId) => `[data-label="${label}"] [data-coding-row="${session}"]`;
const is = (selector: string) => `document.querySelector(${JSON.stringify(selector)}) !== null`;
const isNot = (selector: string) => `document.querySelector(${JSON.stringify(selector)}) === null`;
const SHEET = "[data-sheet-frame]";

/** Clicks the last button (or radio, or switch's label) whose words are `words`, in the sheet on top. */
async function press({ browser }: Opened, words: string) {
	const find = `[...document.querySelectorAll("[role=dialog] :is(button, input[type=radio], label:not(:has([type=radio])))")]
		.filter((each) => (each.getAttribute("aria-label") ?? each.textContent).trim() === ${JSON.stringify(words)}).at(-1)`;
	await browser.wait(`${find} !== undefined`);
	await browser.evaluate(`(() => {
		for (const each of document.querySelectorAll("[data-pressed-next]")) each.removeAttribute("data-pressed-next");
		${find}.setAttribute("data-pressed-next", "");
	})()`);
	await browser.click("[data-pressed-next]");
}

/** Opens the labels' sheet from `session`'s row menu. */
async function openLabels({ browser }: Opened, session: WorkspaceId) {
	const line = `document.querySelector(${JSON.stringify(row(session))}).parentElement`;
	await browser.wait(is(row(session)));
	await browser.evaluate(`${line}.querySelector("[data-coding-more]").setAttribute("data-more-of", "${session}")`);
	// A phone's sidebar slides in: a click before it stands still lands beside the button.
	await browser.settled(`[data-more-of="${session}"]`);
	await browser.evaluate("Promise.all(document.getAnimations().map((each) => each.finished.catch(() => {})))");
	await browser.click(`[data-more-of="${session}"]`);
	await browser.click('[data-coding-action="regolith.labels.label-session"]');
	await browser.settled(SHEET);
}

async function shot({ browser }: Opened, name: string) {
	await browser.screenshot(`${SHOTS}/labels-${name}.png`);
}

function noErrors({ page: { server, browser } }: Opened) {
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(server.errors, []);
}

const drawnDots = (session: WorkspaceId) =>
	`getComputedStyle(document.querySelector(${JSON.stringify(row(session))}), "::before").backgroundImage.split("radial-gradient").length - 1`;

it("labels a session from its menu, lists it by label, and changes and deletes the label", async () => {
	const app = await opened(DESKTOP);
	const { browser, alpha, beta } = app;
	await openLabels(app, alpha);
	await press(app, "New label");
	await browser.type(`${SHEET} input:not([type=radio])`, "Needs review");
	await press(app, "Violet");
	await press(app, "Flag");
	await shot(app, "form");
	await press(app, "Save");
	await browser.wait(is(grouped("Needs review", alpha)));

	await press(app, "New label");
	await browser.type(`${SHEET} input:not([type=radio])`, "Ship");
	await press(app, "Save");
	await browser.wait(is(grouped("Ship", alpha)));
	await browser.wait(`${drawnDots(alpha)} === 2`);
	await shot(app, "sheet");
	await browser.escape();
	await browser.wait(isNot(SHEET));

	await openLabels(app, beta);
	await press(app, "Ship");
	await browser.wait(is(grouped("Ship", beta)));
	await browser.escape();
	await browser.wait(isNot(SHEET));
	await shot(app, "rail");

	// Kept by the server, not the page.
	await browser.reload();
	await browser.wait(is(grouped("Ship", beta)));
	await browser.wait(is(grouped("Needs review", alpha)));

	// Taken off again: the label's group goes with its last session.
	await openLabels(app, alpha);
	await press(app, "Needs review");
	await browser.wait(isNot('[data-label="Needs review"]'));
	await press(app, "Edit Ship");
	await browser.type(`${SHEET} input:not([type=radio])`, "Un");
	await press(app, "Save");
	await browser.wait(is(grouped("UnShip", beta)));
	await press(app, "Edit UnShip");
	await press(app, "Delete label");
	await press(app, "Delete");
	await browser.wait(isNot("[data-labels-section]"));
	await browser.wait(is(row(beta)));
	noErrors(app);
});

it("opens a session from under its label, and keeps a label folded", async () => {
	const app = await opened(DESKTOP, "dark");
	const { browser, alpha } = app;
	await openLabels(app, alpha);
	await press(app, "New label");
	await browser.type(`${SHEET} input:not([type=radio])`, "Bug");
	await press(app, "Save");
	await browser.wait(is(grouped("Bug", alpha)));
	await browser.escape();
	await browser.wait(isNot(SHEET));
	await browser.click(grouped("Bug", alpha));
	await browser.wait(`location.href.includes("${alpha}")`);
	await shot(app, "dark");
	await browser.click('[data-label="Bug"] > button');
	await browser.wait(isNot(grouped("Bug", alpha)));
	await browser.reload();
	await browser.wait(is('[data-label="Bug"] > button[aria-expanded="false"]'));
	noErrors(app);
});

it("labels a session on a phone, where its menu is a sheet too", async () => {
	const app = await opened(PHONE);
	const { browser, alpha } = app;
	await browser.click("[data-title-bar] button");
	await openLabels(app, alpha);
	await press(app, "New label");
	await browser.type(`${SHEET} input:not([type=radio])`, "Bug");
	await shot(app, "phone-form");
	await press(app, "Save");
	await browser.wait(is(grouped("Bug", alpha)));
	await browser.back();
	await browser.wait(isNot(SHEET));
	await shot(app, "phone-rail");
	noErrors(app);
});

it("lists every session of a label, past the first page of 50", async () => {
	const app = await opened(DESKTOP);
	const {
		page: { server, as },
		browser,
		make,
	} = app;
	const me = await server.client(as, context);
	const label: Label = { id: "manymany", name: "Many", color: "teal", icon: null };
	const preference = await me.get(MyPreferences, { key: Labels.name }, context);
	await preference.set({ version: Labels.version, value: [label] }, context);
	const marks = await me.get(MyMarks, {}, context);
	for (let at = 0; at < 55; at++) {
		const session = await make(`Session ${at}`);
		const on = { workspace: session, row: session };
		await marks.set({ ...on, mark: SessionLabels.name, value: label.id }, context);
		await marks.set({ ...on, mark: Labelled.name, value: true }, context);
	}
	await browser.reload();
	await browser.wait(`document.querySelectorAll('[data-label="Many"] [data-coding-row]').length === 55`);
	noErrors(app);
});
