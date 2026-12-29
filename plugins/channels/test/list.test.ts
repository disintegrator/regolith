// A channel's messages in the whole app: paging, the reader's place, the end and the address are the work of the
// browser, the page's chrome and the Coding app together, which no smaller test has.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { DESKTOP, type OpenedPage, openPage, owner, PHONE, type Viewport } from "@earendil-works/pi-roam/v1/testing";
import { FIELD, inView, is, isNot, LIST, message, numbers, topOf } from "./page.ts";
import { PLUGINS, world } from "./world.ts";

let page: OpenedPage | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

async function opened(viewport: Viewport) {
	page = await openPage({ plugins: PLUGINS, as: owner, viewport }, context);
	const made = await world(page.server, page.as);
	assert.deepEqual(page.server.errors, []);
	const at = (piece = "") => `/at/w/${made.project}/t/${made.channel}${piece}?app=pi.coding.app`;
	return { page, browser: page.browser, at, ...made };
}

const toTop = `document.querySelector("${LIST}").scrollBy(0, -1_000_000)`;
const LONG = "Some more words. ".repeat(30);
const WIDTHS = [
	["a desktop", DESKTOP],
	["a phone", PHONE],
] as const;

for (const [width, viewport] of WIDTHS)
	it(`opens a long channel at its end, loads earlier messages above the reader and keeps their place, on ${width}`, async () => {
		const { page, browser, say, at } = await opened(viewport);
		for (let n = 1; n <= 130; n++) await say(n % 7 === 0 ? `Message ${n}\n${LONG}` : `Message ${n}`);
		await page.open(at());
		await browser.wait(inView(130));
		const first = (await browser.evaluate<number[]>(numbers))[0]!;
		assert.ok(first > 1, "only its newest messages are loaded");
		// Where it is at once, before anything the scroll asks for can have come.
		const before = await browser.evaluate(`(() => { ${toTop}; return ${topOf(first)}; })()`);
		await browser.wait(is(message(first - 1)));
		assert.equal(await browser.evaluate(topOf(first)), before, "earlier messages came above it");
		const newest = await say("Newest");
		await browser.wait(is(message(newest)));
		assert.equal(await browser.evaluate(topOf(first)), before, "a new one came at the end");
		assert.equal(await browser.evaluate(inView(newest)), false);
		// Up to the start, every message once and in order.
		while (!(await browser.evaluate(is(message(1))))) {
			const [oldest] = await browser.evaluate<number[]>(numbers);
			await browser.evaluate(toTop);
			await browser.wait(`${numbers}[0] < ${oldest}`);
		}
		assert.deepEqual(
			await browser.evaluate(numbers),
			Array.from({ length: 131 }, (_, at) => at + 1),
		);
		assert.deepEqual(browser.errors, []);
	});

it("follows new messages for a reader at the end", async () => {
	const { page, browser, say, at } = await opened(DESKTOP);
	for (let n = 1; n <= 30; n++) await say(`Message ${n}`);
	await page.open(at());
	await browser.wait(inView(30));
	const newest = await say(`Newest\n${LONG}`);
	await browser.wait(is(message(newest)));
	assert.equal(await browser.evaluate(inView(newest)), true);
	assert.deepEqual(browser.errors, []);
});

it("goes to the newest message by its button, which shows only away from the end", async () => {
	const { page, browser, say, at } = await opened(DESKTOP);
	for (let n = 1; n <= 40; n++) await say(`Message ${n}`);
	await page.open(at());
	await browser.wait(inView(40));
	const button = '[aria-label="Go to the newest message"]';
	const seen = `document.querySelector('${button}').checkVisibility({ visibilityProperty: true })`;
	assert.equal(await browser.evaluate(seen), false);
	await browser.evaluate(toTop);
	await browser.wait(seen);
	await browser.click(button);
	await browser.wait(inView(40));
	await browser.wait(`!${seen}`);
	assert.deepEqual(browser.errors, []);
});

for (const [width, viewport] of WIDTHS)
	it(`opens at a linked message that is pages back in its thread, on ${width}`, async () => {
		const { page, browser, say, at } = await opened(viewport);
		const root = await say("The question");
		const replies: number[] = [];
		for (let n = 1; n <= 180; n++) replies.push(await say(`Reply ${n}`, { root }));
		const linked = replies[20]!;
		await page.open(at(`/-/${root}/${linked}`));
		await browser.wait(is(`${message(linked)}[data-shown]`));
		await browser.wait(inView(linked));
		assert.ok((await browser.evaluate<string>("location.href")).endsWith(`/-/${root}/${linked}?app=pi.coding.app`));
		assert.deepEqual(browser.errors, []);
	});

it("brings the reader back from a thread to where they left the channel, also after a reload", async () => {
	const { page, browser, say, at } = await opened(DESKTOP);
	for (let n = 1; n <= 130; n++) await say(`Message ${n}`);
	await page.open(at());
	await browser.wait(inView(130));
	const [first] = await browser.evaluate<number[]>(numbers);
	await browser.evaluate(toTop);
	await browser.wait(is(message(first! - 1)));
	const open = `${message(first! + 3)} [data-open-thread]`;
	await browser.wait(inView(first! + 3));
	const before = await browser.evaluate<number>(topOf(first! + 3));
	await browser.click(open);
	await browser.wait(is('[data-message-list="thread"]'));
	await browser.click("[data-leave-thread]");
	await browser.wait(`${is('[data-message-list="channel"]')} && ${is(message(first! + 3))}`);
	await browser.wait(`${topOf(first! + 3)} === ${before}`);
	await browser.reload();
	await browser.wait(is(message(first! + 3)));
	await browser.wait(`${topOf(first! + 3)} === ${before}`);
	assert.deepEqual(browser.errors, []);
});

it("shows a thread's replies in order under its first message, and their number at the top level", async () => {
	const { page, browser, say, at } = await opened(DESKTOP);
	const one = await say("One");
	const two = await say("Two");
	const replies = [await say("First", { root: one }), await say("Elsewhere", { root: two })];
	replies.push(await say("Second", { root: one }));
	await page.open(at());
	await browser.wait(`document.querySelector('${message(one)}')?.innerText.includes("2 replies")`);
	assert.deepEqual(await browser.evaluate(numbers), [one, two]);
	await browser.click(`${message(one)} [data-open-thread]`);
	await browser.wait(is(message(replies[2]!)));
	assert.deepEqual(await browser.evaluate(numbers), [one, replies[0], replies[2]]);
	assert.deepEqual(browser.errors, []);
});

it("says that a thread isn't there, and leads back to the channel", async () => {
	const { page, browser, say, at } = await opened(DESKTOP);
	await say("One");
	await page.open(at("/-/77/77"));
	await browser.wait(`document.body.innerText.includes("This thread isn't here any more.")`);
	assert.equal(await browser.evaluate(isNot(FIELD)), true);
	await browser.click("[data-leave-thread]");
	await browser.wait(is(message(1)));
	assert.deepEqual(browser.errors, []);
});
