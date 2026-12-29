// roam-test: server page-tests/channels/server.ts
// The channel's view on a page of its own, against this plugin's real server part: what it shows as the
// reader's role changes.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { ChannelKind, ChannelView } from "../../plugins/channels/contract.ts";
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

const messages = () => document.querySelectorAll("[data-message]").length;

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
