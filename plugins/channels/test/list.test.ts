// A channel's messages in the whole app: paging, the reader's place, the end and the address are the work of the
// browser, the page's chrome and the Coding app together, which no smaller test has.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, PI_WORKSPACE, SelectionList, until } from "@earendil-works/pi-roam/v1";
import { DESKTOP, owner, PHONE, within } from "@earendil-works/pi-roam/v1/testing";
import { ChannelKind, ChannelsBelow, PAGE, ReadUpTo } from "../contract.ts";
import { dotted, FIELD, GROUP, inView, is, isNot, LIST, message, numbers, topOf } from "./page.ts";
import { picture, sharedPage } from "./shared-page.ts";

const onDesktop = sharedPage({ as: owner, viewport: DESKTOP });
const onPhone = sharedPage({ as: owner, viewport: PHONE });

const toTop = `document.querySelector("${LIST}").scrollBy(0, -1_000_000)`;
const TO_END = '[aria-label="Go to the newest message"]';
const BUTTON_SHOWS = `document.querySelector('${TO_END}').checkVisibility({ visibilityProperty: true })`;
const LONG = "Some more words. ".repeat(30);
const WIDTHS = [
	["a desktop", onDesktop],
	["a phone", onPhone],
] as const;

for (const [width, opened] of WIDTHS)
	it(`opens a long channel at its end, loads earlier messages above the reader and keeps their place, on ${width}`, async () => {
		const { page, browser, say, at } = await opened();
		for (let n = 1; n <= 130; n++) await say(n % 7 === 0 ? `Message ${n}\n${LONG}` : `Message ${n}`);
		await page.open(at());
		await browser.wait(inView(130));
		const first = (await browser.evaluate<number[]>(numbers))[0]!;
		assert.ok(first > 1, "only its newest messages are loaded");
		// Where it is at once, before anything the scroll asks for can have come.
		const places = `[${topOf(first)}, ${topOf(first + 1)}]`;
		const before = await browser.evaluate(`(() => { ${toTop}; return ${places}; })()`);
		await browser.wait(is(message(first - 1)));
		assert.deepEqual(await browser.evaluate(places), before, "earlier messages came above it");
		const newest = await say("Newest");
		await browser.wait(is(message(newest)));
		assert.deepEqual(await browser.evaluate(places), before, "a new one came at the end");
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
	const { page, browser, say, at } = await onDesktop();
	for (let n = 1; n <= 30; n++) await say(`Message ${n}`);
	await page.open(at());
	await browser.wait(inView(30));
	const newest = await say(`Newest\n${LONG}`);
	await browser.wait(is(message(newest)));
	assert.equal(await browser.evaluate(inView(newest)), true);
	assert.deepEqual(browser.errors, []);
});

it("goes to the newest message by its button, which shows only away from the end", async () => {
	const { page, browser, say, at } = await onDesktop();
	for (let n = 1; n <= 40; n++) await say(`Message ${n}`);
	await page.open(at());
	await browser.wait(inView(40));
	assert.equal(await browser.evaluate(BUTTON_SHOWS), false);
	await browser.evaluate(toTop);
	await browser.wait(BUTTON_SHOWS);
	await browser.click(TO_END);
	await browser.wait(inView(40));
	await browser.wait(`!${BUTTON_SHOWS}`);
	assert.deepEqual(browser.errors, []);
});

for (const [width, opened] of WIDTHS)
	it(`opens at a linked message that is pages back in its thread, on ${width}`, async () => {
		const { page, browser, say, at } = await opened();
		const root = await say("The question");
		const replies: number[] = [];
		for (let n = 1; n <= 180; n++) replies.push(await say(`Reply ${n}`, { root }));
		const linked = replies[20]!;
		await page.open(at(`/-/${root}/${linked}`));
		await browser.wait(is(`${message(linked)}[data-shown]`));
		await browser.wait(inView(linked));
		assert.ok((await browser.evaluate<string>("location.href")).endsWith(`/-/${root}/${linked}?app=pi.coding.app`));
		// The first of those loaded at once: it waits for the one before it, and is shown then.
		const first = replies.at(-PAGE)!;
		await page.open(at(`/-/${root}/${first}`));
		await browser.wait(`${is(`${message(first)}[data-shown]`)} && ${inView(first)}`);
		assert.deepEqual(browser.errors, []);
	});

it("brings the reader back from a thread to where they left the channel, also after a reload", async () => {
	const { page, browser, say, at } = await onDesktop();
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
	const { page, browser, say, at } = await onDesktop();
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
	const { page, browser, say, at } = await onDesktop();
	await say("One");
	await page.open(at("/-/77/77"));
	await browser.wait(`document.body.innerText.includes("This thread isn't here any more.")`);
	assert.equal(await browser.evaluate(isNot(FIELD)), true);
	await browser.click("[data-leave-thread]");
	await browser.wait(is(message(1)));
	assert.deepEqual(browser.errors, []);
});

it("leaves a channel unread that the reader comes back to above what is new", async () => {
	const { page, browser, say, at, channel } = await onDesktop();
	for (let n = 1; n <= 40; n++) await say(`Message ${n}`);
	await page.open(at());
	await browser.wait(`${inView(40)} && ${is(GROUP)} && !(${dotted(channel)})`);
	await browser.evaluate(toTop);
	// The button says that the list took notice of the scroll.
	await browser.wait(`${inView(1)} && ${BUTTON_SHOWS}`);
	const newest = await say("While they read further up");
	await browser.wait(dotted(channel));
	await browser.click(`${message(2)} [data-open-thread]`);
	await browser.wait(is('[data-message-list="thread"]'));
	// Every mark the page writes from here on would take the dot away for a moment at least.
	await browser.evaluate(`(() => {
		globalThis.gone = 0;
		new MutationObserver(() => { if (!(${dotted(channel)})) globalThis.gone++; }).observe(document.querySelector("${GROUP}"), { childList: true, subtree: true });
	})()`);
	await browser.back();
	await browser.wait(`${is('[data-message-list="channel"]')} && ${inView(1)}`);
	assert.equal(await browser.evaluate(inView(newest)), false);
	// A later message comes after whatever coming back wrote.
	const later = await say("And one more");
	await browser.wait(is(message(later)));
	assert.equal(await browser.evaluate("globalThis.gone"), 0);
	assert.equal(await browser.evaluate(dotted(channel)), true);
	await browser.click(TO_END);
	await browser.wait(`!(${dotted(channel)})`);
	assert.deepEqual(browser.errors, []);
});

it("leaves it unread over a reload too, while the page of messages the reader was at is still loading", async () => {
	const { page, browser, say, at, channel } = await onDesktop();
	for (let n = 1; n <= 130; n++) await say(`Message ${n}`);
	await page.open(at());
	await browser.wait(`${inView(130)} && ${is(GROUP)} && !(${dotted(channel)})`);
	const [first] = await browser.evaluate<number[]>(numbers);
	await browser.evaluate(toTop);
	await browser.wait(`${is(message(first! - 1))} && ${BUTTON_SHOWS}`);
	await browser.evaluate(toTop);
	await browser.wait(inView(first! - 45));
	await say("While they read further up");
	await browser.wait(dotted(channel));
	await browser.reload();
	await browser.wait(inView(first! - 45));
	const later = await say("And one more");
	await browser.wait(is(message(later)));
	await browser.wait(dotted(channel));
	assert.deepEqual(browser.errors, []);
	const marked = await (
		await page.server.client(page.as, context)
	).root(async (ctx) => {
		const list = await ctx.get(SelectionList, {
			screen: "test",
			selection: ChannelsBelow.name,
			workspace: PI_WORKSPACE,
		});
		return (await until(list.list, ({ rows }) => rows.length > 0, within("the channel's row", ctx))).rows[0]?.marks;
	}, context);
	assert.equal(marked?.[ReadUpTo.name], 130);
});

// In a project's own menu, as the + of the Channels group does (people.test.ts).
it("asks for a channel's name when it is made from its project's menu", async () => {
	const { page, browser, project } = await onPhone();
	await page.open(`/at/w/${project}?app=pi.coding.app`);
	await browser.wait(`location.pathname.startsWith("/w/")`);
	await browser.click("[data-coding-rail-open]");
	await browser.wait(`document.querySelector("${GROUP}")?.getBoundingClientRect().left >= 0`);
	await browser.click('[aria-label="Actions for Webshop"]');
	await browser.click('[data-coding-action="pi.coding.new"]');
	await browser.click(`[data-things-make="${ChannelKind.name}"]`);
	await browser.wait(is("[data-channel-name]"));
	await browser.settled("[data-sheet-frame]");
	await picture(browser, "new-channel-phone");
	await browser.type("[data-channel-name]", "releases");
	await browser.click("[data-things-make-go]");
	await browser.wait(`${is(FIELD)} && document.querySelector("[data-title-bar]").innerText.includes("releases")`);
	assert.deepEqual(browser.errors, []);
});
