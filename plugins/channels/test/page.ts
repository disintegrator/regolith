// What the page's tests look for: selectors, and expressions the browser answers.
import type { OpenedPage } from "@earendil-works/pi-roam/v1/testing";
import { HandleKind } from "../contract.ts";

export const LIST = "[data-message-list]";
/** The composer's text. */
export const FIELD = '[data-channel-view] [data-composer-field] [contenteditable="true"]';
export const GROUP = "[data-channels-group]";

export const message = (n: number) => `${LIST} [data-message="${n}"]`;

export const is = (selector: string) => `document.querySelector(${JSON.stringify(selector)}) !== null`;
export const isNot = (selector: string) => `document.querySelector(${JSON.stringify(selector)}) === null`;

/** The numbers of the messages drawn, in their order. */
export const numbers = `[...document.querySelectorAll(${JSON.stringify(`${LIST} [data-message]`)})].map((each) => Number(each.dataset.message))`;

/** How far message `n`'s top is from its list's, in pixels. */
export const topOf = (n: number) => `(() => {
	const row = document.querySelector(${JSON.stringify(message(n))});
	return row === null ? undefined : Math.round(row.getBoundingClientRect().top - row.closest("${LIST}").getBoundingClientRect().top);
})()`;

/** Whether message `n` is wholly inside what its list shows. */
export const inView = (n: number) => `(() => {
	const row = document.querySelector(${JSON.stringify(message(n))});
	if (row === null) return false;
	const { top, bottom } = row.getBoundingClientRect();
	const list = row.closest("${LIST}").getBoundingClientRect();
	return top >= list.top - 1 && bottom <= list.bottom + 1;
})()`;

/** A channel's row in the sidebar's group, and whether it has its dot. */
export const rowOf = (channel: string) => `${GROUP} [data-coding-thing="${channel}"]`;
export const dotted = (channel: string) =>
	`document.querySelector('${rowOf(channel)}')?.closest("li").querySelector('[data-session-mark="unread"]') != null`;

/** Types a message that names the first handle `name` finds, and sends it. */
export async function ask(browser: OpenedPage["browser"], name: string, words: string) {
	await browser.wait(is(FIELD));
	await browser.type(FIELD, `@${name}`);
	await browser.wait(is(`[data-suggestion-group="${HandleKind.name}"] [role="option"]`));
	await browser.wait(isNot('[data-suggestion-group="people"]'));
	await browser.enter();
	await browser.wait(isNot("[data-suggestions]"));
	await browser.type(FIELD, words);
	await browser.click("[data-composer-send]");
}

/** Writes `words` where the cursor is, in place of what is selected, as a person's keys do. */
export const written = (words: string) => `document.execCommand("insertText", false, ${JSON.stringify(words)})`;
