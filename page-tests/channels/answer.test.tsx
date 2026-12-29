// roam-test: server page-tests/channels/server.ts
// What the plugin posts in a thread, drawn by itself: an answer, whole, folded or as a link, and its lines about the work.
import assert from "node:assert/strict";
import { it } from "node:test";
import { type EpochMs, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { type ChannelId, ChannelKind, type Message, type Notice } from "../../plugins/channels/contract.ts";
import { MessageInSession } from "../../plugins/channels/message-entry.tsx";
import { MessageList } from "../../plugins/channels/message-list.tsx";
import { keyOf, MessageRow } from "../../plugins/channels/message-row.tsx";
import facet from "../../plugins/channels/web.tsx";

const FACETS = [{ name: "regolith.channels", facet }];

const TEXT = [
	"## Outcome",
	"The filter **works** again.",
	"```ts\nconst one = 1;\n\nconst two = 2;\n```",
	"- a list\n\n- with a gap",
	"The [last](https://example.org) word.",
].join("\n\n");

const rowOf = (session: SessionId, message: Partial<Message>): Message => ({
	n: 2,
	root: 1,
	author: { kind: "agent", session, handle: "builder" },
	kind: "answer",
	parts: [TEXT],
	audience: "details",
	at: 0 as EpochMs,
	answer: { session, conversation: "1" as NonNullable<Message["answer"]>["conversation"], entry: 9 },
	cut: false,
	notice: null,
	pressed: false,
	...message,
});

function show(page: ComponentPage, session: SessionId, message: Partial<Message>): void {
	page.render(<MessageRow message={rowOf(session, message)} shown={false} workspace={page.team} />);
}

async function sessionIn(page: ComponentPage): Promise<SessionId> {
	const input = { kind: SessionWorkspace.name, workspace: page.team, name: "Label filter", input: {} };
	return sessionOf(await page.things.makeWorkspace({ ...input, by: { kind: "manual" } }));
}

const words = () => document.querySelector("[data-message]")!.textContent;
const fold = (page: ComponentPage, name: string) => page.screen.findByRole("button", { name });

it("folds an answer to its first paragraph, and goes on where the rest starts", async () => {
	const page = await componentPage({ facets: FACETS });
	show(page, await sessionIn(page), {});
	const more = await fold(page, "Show more");
	assert.match(words(), /builder/);
	assert.match(words(), /Outcome\s*The filter works again\./);
	assert.doesNotMatch(words(), /const one|a list|last/);
	assert.equal(more.getAttribute("aria-expanded"), "false");
	await page.user.click(more);
	await waitFor(() => assert.match(words(), /const two = 2;.*with a gap.*The last word/s));
	assert.equal((await fold(page, "Show less")).getAttribute("aria-expanded"), "true");
	await page.user.tab();
	assert.equal(document.activeElement?.closest("[data-message]") !== null, true);
	assert.doesNotMatch(document.activeElement!.textContent, /Show less/, "what was unfolded comes first");
});

it("gives an answer whole, or no words of it, as it was posted", async () => {
	const page = await componentPage({ facets: FACETS });
	const session = await sessionIn(page);
	show(page, session, { audience: "everyone" });
	await waitFor(() => assert.match(words(), /works again.*The last word/s));
	assert.ok(page.screen.queryByRole("button", { name: "Show more" }) === null);
	show(page, session, { audience: "everyone", cut: true });
	await page.screen.findByText("The rest is in the session.");
	show(page, session, { parts: [] });
	await page.screen.findByText("The work has settled. Its answer is in the session.");
	assert.doesNotMatch(words(), /works/);
});

it("leads to the answer in its session, for whoever may open that alone", async () => {
	const page = await componentPage({ as: "viewer", facets: FACETS });
	const session = await sessionIn(page);
	show(page, session, {});
	const link = await page.screen.findByRole("link", { name: "Open in its session" });
	assert.match(link.getAttribute("href") ?? "", new RegExp(`/${session}/`));
	await page.setRole("none");
	await waitFor(() => assert.ok(page.screen.queryByRole("link", { name: "Open in its session" }) === null));
	assert.match(words(), /works again/);
});

it("says in one line that work failed or was stopped, or what didn't reach it", async () => {
	const page = await componentPage({ facets: FACETS });
	const session = await sessionIn(page);
	const said = async (notice: Notice): Promise<string | null> => {
		show(page, session, { author: { kind: "plugin" }, kind: "notice", parts: [], answer: null, notice });
		const { about } = notice;
		const line = await waitFor(() => document.querySelector(`[data-notice-about="${about}"]`) ?? assert.fail(about));
		await page.loaded();
		return line.getAttribute("aria-label");
	};
	assert.equal(await said({ about: "failed", reason: "no_model" }), "The work failed: No model available");
	assert.equal(await said({ about: "failed", reason: "a_new_one" }), "The work failed. Its session says why.");
	assert.equal(await said({ about: "stopped", reason: "aborted" }), "The work was stopped.");
	const missed = { about: "undelivered", n: 4, name: "Anna" } as const;
	assert.equal(
		await said({ ...missed, reason: "archived" }),
		"A message from Anna didn't reach the session. The session is archived.",
	);
	assert.equal(await said({ ...missed, reason: "unreachable" }), "A message from Anna didn't reach the session.");
});

it("draws what an agent posts under its name, folded or marked for agents, with the way to its session", async () => {
	const page = await componentPage({ facets: FACETS });
	const session = await sessionIn(page);
	show(page, session, { kind: "said", answer: null, author: { kind: "agent", session, handle: "" } });
	await fold(page, "Show more");
	assert.match(words(), /An agent.*works again/s);
	assert.doesNotMatch(words(), /const one/);
	const link = await page.screen.findByRole("link", { name: "Open its session" });
	assert.match(link.getAttribute("href") ?? "", new RegExp(session));
	show(page, session, { kind: "said", answer: null, audience: "agents" });
	await page.screen.findByText("For agents");
	assert.match(words(), /builder.*The last word/s);
});

it("moves nothing that is being read as an answer unfolds, also at the thread's end", async () => {
	const page = await componentPage({ facets: FACETS });
	const session = await sessionIn(page);
	const long = Array.from({ length: 30 }, (_, at) => `Paragraph ${at + 1}.`).join("\n\n");
	const rows = Array.from({ length: 12 }, (_, at) => rowOf(session, { n: at + 2, parts: [long] }));
	page.render(
		<div style={{ display: "flex", flexDirection: "column", blockSize: 500 }}>
			<MessageList
				canLoadEarlier={false}
				hasEarlier={false}
				keyOf={keyOf}
				label="Messages"
				loadEarlier={() => {}}
				name="thread"
				reaches={() => true}
				renderRow={(row) => <MessageRow message={row} shown={false} workspace={page.team} />}
				rows={rows}
			/>
		</div>,
	);
	const last = await waitFor(() => document.querySelector('[data-message="13"] [data-answer] p') ?? assert.fail());
	const { top } = last.getBoundingClientRect();
	assert.equal(document.querySelector("[data-message-list]")!.scrollTop, 0, "at the end");
	await page.user.click(document.querySelector('[data-message="13"] [data-answer-fold]')!);
	await page.screen.findByText("Paragraph 30.");
	await waitFor(() => assert.ok(Math.abs(last.getBoundingClientRect().top - top) < 1));
	assert.ok(document.querySelector("[data-message-list]")!.scrollTop < -100, "the rest is below");
});

it("shows a channel's message in a session without a way to it, for who can't reach the channel from there", async () => {
	const page = await componentPage({ facets: FACETS });
	const session = await sessionIn(page);
	const channel = await page.make(ChannelKind, { name: "general" });
	const show = (of: ChannelId) => {
		const entry = { data: { channel: of, root: 1, n: 1, text: "fix the filter" } };
		page.render(<MessageInSession {...({ entry, session } as unknown as Parameters<typeof MessageInSession>[0])} />);
	};
	show(channel);
	const link = await page.screen.findByRole("link", { name: "general" });
	assert.match(link.getAttribute("href") ?? "", new RegExp(`/${page.team}/t/${channel}/-/1/1`));
	show("01900000-0000-7000-8000-000000000009" as ChannelId);
	await waitFor(() => assert.ok(page.screen.queryByRole("link") === null));
	await page.loaded();
	assert.ok(page.screen.queryByRole("link") === null);
	await page.screen.findByText("fix the filter");
});
