// roam-test: server page-tests/channels/server.ts
// The channel's view on a page of its own, against this plugin's real server part: what it asks the
// server for, what it says when that fails, and what it shows as the reader's role changes.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, ChordError, contribute, defineFacet, MyMarks } from "@earendil-works/pi-roam/v1";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { navigate, PageConnection, ThingPart } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { ChannelKind, ChannelView, PAGE, ReadUpTo } from "../../plugins/channels/contract.ts";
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

/** The reads the page marked: the number of the newest message seen, each time it was written. */
const marked = (page: ComponentPage) =>
	page.calls.log.flatMap(({ method, args }) => {
		const [written] = args as [{ mark?: string; value?: unknown }?];
		return method === "set" && written?.mark === ReadUpTo.name ? [written.value] : [];
	});

it("marks nothing read in a tab that isn't in front, until it is", async () => {
	const page = await componentPage({ as: "participant", facets: FACETS });
	const channel = await channelOf(page, 2);
	const show = (state: DocumentVisibilityState) => {
		Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
		document.dispatchEvent(new Event("visibilitychange"));
	};
	show("hidden");
	page.show(channel, ChannelView);
	await page.screen.findByText("Message 2");
	await page.loaded();
	assert.deepEqual(marked(page), []);
	show("visible");
	await waitFor(() => assert.deepEqual(marked(page), [2]));
});

it("writes a mark the connection took down with it again once it is back, and says nothing of it", async () => {
	const connection = { set: (_state: "connecting" | "connected") => {} };
	// The first by name is the page's connection.
	const own = defineFacet((host) => {
		contribute(host, "a.connection", (self) => {
			const state = self.writable<"connecting" | "connected">("connected");
			connection.set = (next) => state.set(next);
			self.contribute(PageConnection, state);
		});
	});
	const page = await componentPage({ as: "participant", facets: [...FACETS, { name: "a.connection", facet: own }] });
	const channel = await channelOf(page, 2);
	page.calls.refuse(MyMarks, "set", new ChordError({ code: "unavailable", message: "the link closed" }));
	page.show(channel, ChannelView);
	await waitFor(() => assert.deepEqual(marked(page), [2]));
	await page.loaded();
	assert.ok(page.screen.queryByText(/link closed/) === null);
	connection.set("connecting");
	await page.loaded();
	connection.set("connected");
	await waitFor(() => assert.deepEqual(marked(page), [2, 2]));
});

it("lets an Editor set how many sessions may work at once, and shows it to others", async () => {
	const page = await componentPage({ facets: FACETS });
	const channel = await page.make(ChannelKind, { name: "general" });
	page.render(<ThingPart part="Settings" thing={channel} workspace={page.team} />);
	const cap = () => document.querySelector("[data-channel-cap]")?.textContent ?? "";
	await waitFor(() => assert.match(cap(), /5$/));
	await page.user.click(document.querySelector("[data-channel-cap] button, button[data-channel-cap]")!);
	await page.user.click(await page.screen.findByRole("menuitemradio", { name: "10" }));
	await waitFor(() => assert.match(cap(), /10$/));
	await page.setRole("participant");
	await page.loaded();
	assert.match(cap(), /10$/);
	assert.ok(document.querySelector("[data-channel-cap] button, button[data-channel-cap]") === null);
});

it("lets an Editor choose what a thread gets of an answer, and says what that means", async () => {
	const page = await componentPage({ facets: FACETS });
	const channel = await page.make(ChannelKind, { name: "general" });
	page.render(<ThingPart part="Settings" thing={channel} workspace={page.team} />);
	const answers = () => document.querySelector("[data-channel-answers]")?.textContent ?? "";
	await waitFor(() => assert.match(answers(), /Default \(First paragraph\)$/));
	await page.screen.findByText("Everyone in the channel reads the first paragraph, and can unfold the rest.");
	await page.user.click(document.querySelector("[data-channel-answers] button, button[data-channel-answers]")!);
	await page.user.click(await page.screen.findByRole("menuitemradio", { name: "Link only" }));
	await waitFor(() => assert.match(answers(), /Link only$/));
	await page.screen.findByText("The channel gets no words of the answer: only who may open the session reads it.");
});
