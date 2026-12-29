// roam-test: server page-tests/channels/server.ts
// The channel's view on a page of its own, against this plugin's real server part: what it asks the
// server for, what it says when that fails, and what it shows as the reader's role changes.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { navigate } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { ChannelKind, ChannelView, PAGE } from "../../plugins/channels/contract.ts";
import facet from "../../plugins/channels/web.tsx";

const FACETS = [{ name: "regolith.channels", facet }];

/** A channel with `count` messages, posted by the page's own person. */
async function channelOf(page: ComponentPage, count: number) {
	const thing = await page.make(ChannelKind, { name: "general" });
	await page.host.root(async (ctx) => {
		const channel = await ctx.get(ChannelKind.contract, { workspace: page.team, thing });
		for (let n = 1; n <= count; n++)
			await channel.post!({ root: 0, parts: [`Message ${n}`], audience: "everyone" }, ctx);
	}, BACKGROUND_CONTEXT);
	return thing;
}

const messages = () => document.querySelectorAll("[data-message-list] [data-message]").length;

it("takes the composer away from someone who may only read now, and the channel from someone who may not", async () => {
	const page = await componentPage({ as: "participant", facets: FACETS });
	page.show(await channelOf(page, 1), ChannelView);
	await page.screen.findByText("Message 1");
	await waitFor(() => assert.ok(document.querySelector("[data-composer-field]") !== null));
	await page.setRole("viewer");
	await page.screen.findByText("You can read this channel, but not write in it.");
	assert.ok(document.querySelector("[data-composer-field]") === null);
	await page.screen.findByText("Message 1");
	await page.setRole("none");
	await waitFor(() => assert.equal(messages(), 0));
	await page.screen.findByText("Not available");
});

/** How often the page asked for older messages. */
const asked = (page: ComponentPage) => page.calls.log.filter(({ method }) => method === "more").length;
const goUp = () => document.querySelector("[data-message-list]")!.scrollBy(0, -1_000_000);

it("says why earlier messages didn't load, and asks again only when told to", async () => {
	const page = await componentPage({ as: "participant", facets: FACETS });
	const channel = await channelOf(page, PAGE + 20);
	page.calls.refuse(ChannelKind, "more", new Error("The line went dead."));
	page.show(channel, ChannelView);
	await waitFor(() => assert.ok(messages() > 0));
	const loaded = messages();
	goUp();
	await page.screen.findByText("The line went dead.");
	await page.loaded();
	assert.equal(asked(page), 1);
	assert.equal(messages(), loaded);
	await page.user.click(await page.screen.findByRole("button", { name: "Try again" }));
	await waitFor(() => assert.equal(messages(), PAGE + 20));
	assert.ok(page.screen.queryByText("The line went dead.") === null);
	assert.equal(asked(page), 2);
});

it("gives up on a linked message that isn't in the thread, and shows the thread as ever", async () => {
	const page = await componentPage({ as: "participant", facets: FACETS });
	const channel = await channelOf(page, 1);
	await page.host.root(async (ctx) => {
		const held = await ctx.get(ChannelKind.contract, { workspace: page.team, thing: channel });
		for (let n = 1; n <= PAGE + 20; n++)
			await held.post!({ root: 1, parts: [`Reply ${n}`], audience: "everyone" }, ctx);
	}, BACKGROUND_CONTEXT);
	page.show(channel, ChannelView);
	await page.screen.findByText("Message 1");
	const { pathname, search } = location;
	navigate(`${pathname}/-/1/9999${search}`);
	await page.screen.findByText(`Reply ${PAGE + 20}`);
	await page.loaded();
	assert.equal(asked(page), 0, "what is loaded reaches past it already");
	goUp();
	await page.screen.findByText("Reply 1");
	await page.loaded();
	assert.equal(asked(page), 1);
});
