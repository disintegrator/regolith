// roam-test: server page-tests/channels/server.ts
// The composer of a thread with work, drawn by itself: whom a reply reaches, and what it starts with.
import assert from "node:assert/strict";
import { it } from "node:test";
import { type EpochMs, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { type SendPart, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { type ChannelId, HandleMention, type RunCard } from "../../plugins/channels/contract.ts";
import { ReplyComposer } from "../../plugins/channels/reply-composer.tsx";
import facet from "../../plugins/channels/web.tsx";

const FACETS = [{ name: "regolith.channels", facet }];

async function sessionIn(page: ComponentPage): Promise<SessionId> {
	const input = { kind: SessionWorkspace.name, workspace: page.team, name: "Label filter", input: {} };
	return sessionOf(await page.things.makeWorkspace({ ...input, by: { kind: "manual" } }));
}

/** Draws the composer of a thread whose work is `run`; answers what it posts, each post answered by `answer`. */
function show(page: ComponentPage, run: Partial<RunCard>, answer: () => Promise<void> = async () => {}, times = 1) {
	const posts: SendPart[][] = [];
	const card: RunCard = {
		root: 1,
		session: null,
		handle: { handle: "h1", name: "builder" },
		startedWith: 1,
		startedBy: { person: page.person, name: "Anna" },
		standing: "settled",
		since: 0 as EpochMs,
		reason: "",
		questions: 0,
		wakesAt: null,
		waiting: false,
		declared: { running: "", waitingFor: "" },
		...run,
	};
	const post = async (parts: SendPart[]) => {
		posts.push(parts);
		await answer();
	};
	const channel = "c1" as ChannelId;
	page.render(
		<>
			{Array.from({ length: times }, (_, at) => (
				<ReplyComposer
					channel={channel}
					// oxlint-disable-next-line react/no-array-index-key -- all are the same.
					key={at}
					onSent={() => {}}
					placeholder="Reply"
					post={post}
					root={1}
					run={card}
					workspace={page.team}
				/>
			))}
		</>,
	);
	return posts;
}

const field = () => document.querySelector<HTMLElement>('[data-composer-field] [contenteditable="true"]')!;
/** What is in the field, a handle's chip as it is said. */
const written = () =>
	field()
		.innerText.replaceAll(/[\u200B-\u200D\uFEFF\u2060]/g, "")
		.replaceAll(/@\nbuilder\nHandle\s*/g, "@builder ")
		.trim();
const send = (page: ComponentPage) => page.user.click(document.querySelector("[data-composer-send]")!);
const REACHES = "Goes to @builder's session, and people here read it.";
const TALK = "Only people here read it. Name @builder to send it to the session.";
const STAYS = "Only people here read it.";

it("starts a reply with the work's handle, again after each one, and says it is talk without it", async () => {
	const page = await componentPage({ facets: FACETS });
	const posts = show(page, { session: await sessionIn(page) });
	await page.screen.findByText(REACHES);
	assert.equal(written(), "@builder");
	await page.user.click(field());
	await page.user.keyboard("go on");
	await send(page);
	await waitFor(() => assert.equal(posts.length, 1));
	const [mention, words] = posts[0]!;
	assert.deepEqual(mention, {
		kind: "mention",
		type: HandleMention.name,
		subject: { workspace: page.team, thing: "h1" },
		label: "builder",
	});
	assert.ok(typeof words === "string" && words.trim() === "go on");
	await waitFor(() => assert.equal(written(), "@builder"));
	await page.user.click(field());
	await page.user.keyboard("{Control>}a{/Control}{Backspace}");
	await page.screen.findByText(TALK);
	assert.equal(written(), "", "it isn't filled in again by itself");
	await page.user.keyboard("thanks");
	await send(page);
	await waitFor(() => assert.deepEqual(posts[1], ["thanks"]));
	await page.screen.findByText(REACHES);
});

it("keeps a reply that was refused, and a draft someone began", async () => {
	const page = await componentPage({ facets: FACETS });
	const run = { session: await sessionIn(page) };
	show(page, run, async () => {
		throw new Error("You may not send to this session's agent.");
	});
	await page.screen.findByText(REACHES);
	await page.user.click(field());
	await page.user.keyboard("go on");
	await send(page);
	await page.screen.findByText("You may not send to this session's agent.");
	assert.match(written(), /^@builder go on$/);
	page.render(<p>Elsewhere</p>);
	await page.screen.findByText("Elsewhere");
	show(page, run);
	await page.screen.findByText(REACHES);
	assert.match(written(), /^@builder go on$/);
});

it("fills nothing in where no reply reaches the work, and takes out what was filled in before", async () => {
	const page = await componentPage({ facets: FACETS });
	const session = await sessionIn(page);
	show(page, { session });
	await page.screen.findByText(REACHES);
	show(page, { session, standing: "stopped", reason: "archived" });
	await page.screen.findByText(STAYS);
	assert.equal(written(), "");
	show(page, { standing: "gone" });
	await page.screen.findByText(STAYS);
	assert.equal(written(), "");
});

it("fills nothing in for a reader who may not send to the session", async () => {
	const page = await componentPage({ as: "viewer", facets: FACETS });
	show(page, { session: await sessionIn(page) });
	await page.screen.findByText(STAYS);
	assert.equal(written(), "");
	await page.setRole("participant");
	await page.screen.findByText(REACHES);
	assert.equal(written(), "@builder");
});

it("fills the handle in once where two composers show one thread's draft, as beside a session", async () => {
	const page = await componentPage({ facets: FACETS });
	const posts = show(page, { session: await sessionIn(page) }, undefined, 2);
	await waitFor(() => assert.equal(page.screen.getAllByText(REACHES).length, 2));
	assert.equal(written(), "@builder");
	await page.user.click(field());
	await page.user.keyboard("go on");
	await send(page);
	await waitFor(() => assert.equal(posts.length, 1));
	await waitFor(() => assert.equal(written(), "@builder"));
	await page.loaded();
	assert.equal(written(), "@builder");
});
