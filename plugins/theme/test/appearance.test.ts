import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, ids, openPage, owner, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";

const plugins = [await pluginRepository("theme")];
const { PICTURES } = process.env;

it("follows System and explicit overrides across the page, row menus and Preferences", async () => {
	const page = await openPage({ plugins, as: owner, viewport: DESKTOP, colorScheme: "light" }, context);
	const { browser } = page;
	const background = (selector: string, pseudo = "") =>
		`getComputedStyle(document.querySelector('${selector}'), '${pseudo}').backgroundColor`;
	const picture = async (name: string) => {
		if (!PICTURES) return;
		await browser.evaluate(`Promise.all(document.getAnimations()
			.filter((a) => a.timeline === document.timeline && a.effect?.getTiming().iterations !== Infinity)
			.map((a) => a.finished.catch(() => {})))`);
		await browser.screenshot(`${PICTURES}/${name}.png`);
	};
	const centre = async (selector: string) => {
		const { x, y, width, height } = await browser.box(selector);
		return { x: x + width / 2, y: y + height / 2 };
	};
	const menu = async (scheme: "light" | "dark", popup: string) => {
		const dark = scheme === "dark";
		const rename = `${popup} [data-coding-action="pi.coding.rename"]`;
		await browser.settled(popup);
		await browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", ...(await centre(rename)) });
		await browser.wait(`document.querySelector('${rename}[data-highlighted]')`);
		assert.equal(await browser.evaluate(background(popup)), dark ? "rgb(23, 23, 23)" : "rgb(255, 255, 255)");
		assert.equal(await browser.evaluate(background(rename)), dark ? "rgb(64, 64, 64)" : "rgb(244, 244, 245)");
		const divider = await browser.box(`${popup} [role="separator"]`);
		assert.ok(divider.width > (await browser.box(rename)).width, "divider reaches past the inset highlight");
		await picture(`menu-${scheme}`);

		await browser.click(`${popup} [data-coding-action="pi.coding.remove"]`);
		await browser.settled("[data-coding-confirm]");
		for (const selector of ["[data-things-confirm-cancel]", "[data-things-confirm-go]"]) {
			const style = `getComputedStyle(document.querySelector('${selector}'))`;
			assert.deepEqual(await browser.evaluate(`[${style}.padding, ${style}.borderRadius]`), ["6px 16px", "8px"]);
		}
		await picture(`confirm-${scheme}`);
		await browser.click("[data-things-confirm-cancel]");
		await browser.wait(`!document.querySelector('[data-coding-confirm]')`);
	};
	try {
		const things = await thingsStore(page.server.host, context);
		const by = { kind: "person", person: page.as.person } as const;
		for (const name of ["Review the settings panel", "Compare light and dark mode"]) {
			await things.makeWorkspace(
				{ kind: SessionWorkspace.name, workspace: things.pi, name, input: {}, by },
				context,
			);
		}
		await page.open("/?app=pi.coding.app");
		assert.deepEqual(page.server.errors, []);
		await browser.wait(
			`document.querySelector('[data-composer-send]') && document.querySelector('[data-coding-row]')`,
		);
		const backdrop = `getComputedStyle(document.querySelector('[data-coding-app] > main')).backgroundImage`;
		const photo = /url\("([^"]+)"\)/.exec(await browser.evaluate<string>(backdrop))?.[1];
		assert.ok(photo, "the new session screen has a photograph");
		assert.equal(new URL(photo).origin, await browser.evaluate("location.origin"));
		await browser.evaluate(`(async () => {
			const image = new Image();
			image.src = ${JSON.stringify(photo)};
			await image.decode();
		})()`);
		const canvas = background("body");
		const sidebar = background("[data-coding-sidebar]");
		const field = background("[data-composer-field]");
		const send = background("[data-composer-send]", "::before");
		const label = `getComputedStyle(document.querySelector('[data-coding-row]')).color`;
		const colours = () => browser.evaluate(`[${canvas}, ${sidebar}, ${label}, ${field}, ${send}]`);
		const white = "rgb(255, 255, 255)";
		const black = "rgb(0, 0, 0)";
		const green = "rgb(32, 116, 74)";
		assert.deepEqual(await colours(), [white, "rgb(244, 244, 245)", "rgb(78, 78, 82)", "rgb(250, 250, 250)", green]);
		await picture("coding-light");
		await browser.click("[data-coding-places] [data-coding-more]");
		await menu("light", "[data-coding-menu]");
		await browser.colorScheme("dark");
		await browser.wait(`${field} === 'rgb(10, 10, 10)'`);
		assert.deepEqual(await colours(), [black, black, "rgb(190, 190, 190)", "rgb(10, 10, 10)", green]);
		await picture("coding-dark");
		const row = await centre("[data-coding-row]");
		for (const type of ["mousePressed", "mouseReleased"]) {
			await browser.call("Input.dispatchMouseEvent", { type, button: "right", clickCount: 1, ...row });
		}
		await menu("dark", "[data-coding-context-menu]");
		await browser.click("[data-coding-row]");
		await browser.wait(`document.querySelector('[data-coding-session]')`);
		assert.equal(await browser.evaluate(backdrop), "none", "open conversations keep the plain canvas");
		const project = await things.makeWorkspace(
			{
				kind: Project.name,
				workspace: things.pi,
				name: "Example",
				input: { folder: ids.folder(process.cwd()) },
				by,
			},
			context,
		);
		await browser.click(`[data-coding-row="${project}"]`);
		await browser.wait(`document.querySelector('[data-coding-project] [data-composer-send]')`);
		assert.ok((await browser.evaluate<string>(backdrop)).includes(photo), "the project shows the same photograph");
		await browser.click("[data-account]");
		await browser.click('[data-me-section="preferences"]');
		const choice = '[data-preference-choice="pi.chrome.theme"]';
		await browser.wait(`document.querySelector('${choice}')`);
		const modal = background('[data-me="modal"]');
		assert.equal(await browser.evaluate(modal), black);
		await picture("preferences-dark");
		await browser.click(choice);
		await browser.click('[data-pick-option="light"]');
		await browser.wait(`document.documentElement.dataset.colorScheme === 'light'`);
		assert.equal(await browser.evaluate(canvas), white);
		assert.equal(await browser.evaluate(modal), white);
		await picture("preferences-light");
		await browser.colorScheme("light");
		await browser.click(choice);
		await browser.click('[data-pick-option="dark"]');
		await browser.wait(`document.documentElement.dataset.colorScheme === 'dark'`);
		assert.equal(await browser.evaluate(canvas), black);
		assert.equal(await browser.evaluate(modal), black);
		assert.deepEqual(browser.errors, []);
		assert.deepEqual(page.server.errors, []);
	} finally {
		await page.close(context);
	}
});
