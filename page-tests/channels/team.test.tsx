// roam-test: server page-tests/channels/server.ts
// What a person does with a team, each part drawn by itself: starting one, writing to it or to people, its card, and its
// question. What would hurt: a team by accident or twice, words lost, a button for who may not press it, and an answer
// that hides what is missing.
import assert from "node:assert/strict";
import { it } from "node:test";
import { ChordError, type EpochMs, type PersonId } from "@earendil-works/pi-roam/v1";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { type ChannelId, HandleKind, type Question, type TeamCard } from "../../plugins/channels/contract.ts";
import { type More, ReplyComposer } from "../../plugins/channels/reply-composer.tsx";
import { type Steer, TeamPanel } from "../../plugins/channels/team-panel.tsx";
import { TeamQuestion } from "../../plugins/channels/team-question.tsx";
import facet from "../../plugins/channels/web.tsx";

const FACETS = [{ name: "regolith.channels", facet }];
const NONE = 0 as EpochMs;
const SAM = { person: "sam" as PersonId, name: "Sam" };

const cardOf = (more: Partial<TeamCard> = {}): TeamCard => ({
	root: 1,
	startedWith: 1,
	startedBy: SAM,
	goal: 1,
	seats: [
		{ seat: "b", handle: "b", name: "builder" },
		{ seat: "r", handle: "r", name: "reviewer" },
	],
	sessions: [],
	setup: { ready: 3, of: 3, failed: [] },
	wokenAt: 5 as EpochMs,
	rechecked: true,
	dispatch: "open",
	pausedBy: null,
	running: [],
	now: null,
	parts: [],
	writing: NONE,
	attention: [],
	outcome: "none",
	endedBy: null,
	endedAt: NONE,
	missing: [],
	answerAt: 0,
	...more,
});

type Posted = { readonly text: string; readonly more: More };
const field = () => document.querySelector<HTMLElement>('[data-composer-field] [contenteditable="true"]')!;
const send = (page: ComponentPage) => page.user.click(document.querySelector("[data-composer-send]")!);
const words = (parts: readonly SendPart[]) =>
	parts.map((part) => (typeof part === "string" ? part : `@${part.label}`)).join("");

/** The composer over what it posts, each post answered by `answer`. */
function compose(
	page: ComponentPage,
	props: Partial<Parameters<typeof ReplyComposer>[0]> = {},
	answer: (at: number) => unknown = () => {},
) {
	const posts: Posted[] = [];
	page.render(
		<ReplyComposer
			channel={"c1" as ChannelId}
			onSent={() => {}}
			placeholder="Write"
			post={async (parts, _ctx, more) => {
				posts.push({ text: words(parts), more });
				const failure = answer(posts.length);
				if (failure instanceof Error) throw failure;
			}}
			root={0}
			run={undefined}
			workspace={page.team}
			{...props}
		/>,
	);
	return posts;
}
/** Goes to the field, once it is there. */
async function enter(page: ComponentPage) {
	await waitFor(() => assert.ok(document.querySelector('[data-composer-field] [contenteditable="true"]') !== null));
	await page.user.click(field());
}
/** Writes a handle as a person does: its first letters, and the suggestion. */
async function name(page: ComponentPage, handle: string) {
	await enter(page);
	await page.user.keyboard(`@${handle}`);
	await waitFor(() =>
		assert.ok(document.querySelector(`[data-suggestion-group="${HandleKind.name}"] [role="option"]`) !== null),
	);
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.ok(document.querySelector("[data-suggestions]") === null));
}

it("says that a message starts a team before it is sent, and sends the very handles it said", async () => {
	const page = await componentPage({ facets: FACETS });
	const [builder, reviewer] = [
		await page.make(HandleKind, { name: "builder" }),
		await page.make(HandleKind, { name: "reviewer" }),
	];
	const posts = compose(page);
	await name(page, "reviewer");
	assert.ok(document.querySelector("[data-starts-team]") === null);
	await name(page, "builder");
	await page.screen.findByText(/^Send to team: @builder and @reviewer\./);
	await page.user.keyboard("fix it");
	await send(page);
	await waitFor(() => assert.equal(posts.length, 1));
	const { to, requestId } = posts[0]!.more;
	assert.ok(to?.kind === "start" && requestId !== undefined);
	assert.deepEqual([...to.handles].toSorted(), [builder, reviewer].map(String).toSorted());
});

it("sends nothing yet where a typed name became a handle only by sending, and keeps the words", async () => {
	const page = await componentPage({ facets: FACETS });
	await page.make(HandleKind, { name: "builder" });
	await page.make(HandleKind, { name: "reviewer" });
	const posts = compose(page);
	await name(page, "builder");
	await page.user.keyboard("and @reviewer");
	await send(page);
	await page.loaded();
	assert.equal(posts.length, 0);
	await page.screen.findByText(/^This now goes to a team: @builder and @reviewer\./);
	assert.match(field().innerText, /reviewer/);
	await send(page);
	await waitFor(() => assert.equal(posts[0]?.more.to?.kind, "start"));
});

it("posts once what isn't known to have come, and says honestly what it knows", async () => {
	const page = await componentPage({ facets: FACETS });
	let there: number | null | Error = new Error("no link");
	const lost = new Error("the link closed");
	const posts = compose(
		page,
		{
			lookup: async () => {
				if (there instanceof Error) throw there;
				return there;
			},
		},
		(at) =>
			at < 3 ? lost : at === 3 ? new ChordError({ code: "invalid", reason: "args", message: "no" }) : undefined,
	);
	await enter(page);
	await page.user.keyboard("Hello");
	await send(page);
	await page.screen.findByText(/We couldn't confirm that this was sent/);
	assert.match(field().innerText, /Hello/);
	there = null;
	await send(page);
	await page.screen.findByText("This wasn't sent. Send it again.");
	const ids = () => posts.map(({ more }) => more.requestId);
	assert.equal(ids()[1], ids()[0], "the same post again");
	await send(page);
	await waitFor(() => assert.equal(posts.length, 3));
	assert.notEqual(ids()[2], ids()[0], "one that never came is dead");
	await page.loaded();
	assert.match(field().innerText, /Hello/, "refused, it is kept");
	await send(page);
	await waitFor(() => assert.equal(field().innerText.trim(), ""));
	// The answer was lost, and it had come: nothing is said, and it isn't left to be sent again.
	there = 9;
	const more = compose(page, { root: 4, lookup: async () => 9 }, () => lost);
	await enter(page);
	await page.user.keyboard("Once");
	await send(page);
	await waitFor(() => assert.equal(field().innerText.trim(), ""));
	assert.equal(more.length, 1);
});

it("in a team's thread writes to the team, answers its question, or to people alone, and to the team again after", async () => {
	const page = await componentPage({ facets: FACETS });
	const question = { goal: 1, id: 2 } as Question;
	const posts = compose(page, { root: 1, team: cardOf(), question });
	await page.screen.findByText("Goes to the team and answers its question.");
	const write = async (text: string) => {
		await enter(page);
		await page.user.keyboard(text);
		await send(page);
	};
	await write("Left");
	await waitFor(() => assert.deepEqual(posts[0]?.more.answers, 2));
	assert.deepEqual(posts[0]!.more.to, { kind: "team", goal: 1 });
	await page.user.click(await page.screen.findByRole("button", { name: "People here" }));
	await page.screen.findByText("Only people here read it.");
	await write("Lunch?");
	await waitFor(() => assert.deepEqual(posts[1]?.more.to, { kind: "people" }));
	assert.equal(posts[1]!.more.answers, undefined);
	await page.screen.findByText("Goes to the team and answers its question.");
	compose(page, { root: 1, team: cardOf({ outcome: "complete" }) });
	await page.screen.findByText("The team's work here is over. Only people here read it.");
});

/** Draws the card for the page's own person, who started the team or manages the channel, or neither. */
function panel(page: ComponentPage, card: Partial<TeamCard>, { mine = false, manages = false, writes = true } = {}) {
	const calls: unknown[][] = [];
	const steer: Steer = {
		hold: async (...[root, how]) => void calls.push([how, root]),
		goOn: writes ? async (...[root, id]) => void calls.push(["go on", root, id]) : undefined,
		manages,
	};
	const startedBy = mine ? { person: page.person, name: "Me" } : SAM;
	page.render(<TeamPanel card={cardOf({ startedBy, ...card })} steer={steer} />);
	return calls;
}
const acts = () =>
	[...document.querySelectorAll<HTMLElement>("[data-team-act]")].map((each) => each.dataset["teamAct"]);
const says = () => document.querySelector("[data-team]")?.textContent ?? "";
const stands = async (standing: string) =>
	waitFor(() => assert.ok(document.querySelector(`[data-team="${standing}"]`) !== null, says()));

it("lets only who started it or a manager pause, resume and end it, and ends nothing before asking", async () => {
	const page = await componentPage({ facets: FACETS });
	panel(page, {});
	await stands("working");
	assert.deepEqual(acts(), []);
	const calls = panel(page, {}, { mine: true });
	await waitFor(() => assert.deepEqual(acts(), ["pause", "end"]));
	await page.user.click(document.querySelector('[data-team-act="pause"]')!);
	await page.user.click(document.querySelector('[data-team-act="end"]')!);
	await page.screen.findByText("End this team?");
	assert.deepEqual(calls, [["pause", 1]]);
	await page.user.click(page.screen.getAllByRole("button", { name: "End team" }).at(-1)!);
	await waitFor(() => assert.deepEqual(calls.at(-1), ["end", 1]));
	panel(page, { dispatch: "paused", pausedBy: SAM, running: [{ seat: "b", since: NONE }] }, { manages: true });
	await stands("paused");
	assert.match(says(), /Paused by Sam\. Nothing new starts\..*1 session is finishing/);
	assert.deepEqual(acts(), ["resume", "end"]);
	// Also where the server paused it, whatever for.
	const attention = [{ id: 0, about: "much-work", seat: "" }];
	const resumed = panel(page, { dispatch: "paused", attention }, { mine: true });
	await stands("needs-you");
	assert.match(says(), /has done a lot of work without finishing/);
	assert.deepEqual(acts(), ["resume", "end"]);
	await page.user.click(document.querySelector('[data-team-act="resume"]')!);
	await waitFor(() => assert.deepEqual(resumed, [["go on", 1, undefined]]));
	panel(page, { dispatch: "paused", attention });
	await waitFor(() => assert.deepEqual(acts(), []));
});

it("says what a person has to do, and lets what came from outside through only by who answers for the team", async () => {
	const page = await componentPage({ facets: FACETS });
	const attention = [
		{ id: 3, about: "outside-input", seat: "b" },
		{ id: 4, about: "no-result", seat: "r" },
		{ id: 5, about: "something-new", seat: "r" },
	];
	const calls = panel(page, { attention });
	await stands("needs-you");
	assert.match(
		says(),
		/@builder's session got a message.*@reviewer's session ended its turn.*The team needs a person\./,
	);
	assert.deepEqual(acts(), ["retry"]);
	await page.user.click(document.querySelector('[data-team-act="retry"]')!);
	await waitFor(() => assert.deepEqual(calls, [["go on", 1, 4]]));
	panel(page, { attention }, { mine: true });
	await waitFor(() => assert.deepEqual(acts(), ["letGoOn", "retry", "pause", "end"]));
	const failed = [{ seat: "b", reason: "uncertain" }];
	panel(page, { wokenAt: NONE, setup: { ready: 2, of: 3, failed } }, { mine: true });
	await stands("could-not-start");
	assert.match(says(), /One may be left over in the project/);
	assert.deepEqual(acts(), ["retry", "end"]);
});

it("never shows a partial answer as done, nor an end as if nothing could still run", async () => {
	const page = await componentPage({ facets: FACETS });
	panel(page, { outcome: "partial", missing: [{ check: "contrast", why: "blocked", seat: "r" }] }, { mine: true });
	await stands("partial");
	assert.match(says(), /Not checked: contrast \(@reviewer couldn't do it\)\./);
	assert.deepEqual(acts(), []);
	panel(page, {
		outcome: "cancelled",
		endedBy: SAM,
		attention: [{ id: 9, about: "stop-unconfirmed", seat: "b" }],
	});
	await stands("ended");
	assert.match(says(), /Sam ended it\..*@builder may still be working\./);
	panel(page, { outcome: "unconfirmed", attention: [{ id: 7, about: "answer-unconfirmed", seat: "facilitator" }] });
	await stands("needs-you");
	assert.match(says(), /its answer couldn't be confirmed/);
});

it("takes one press for a question, keeps the others from it meanwhile, and says who answered", async () => {
	const page = await componentPage({ facets: FACETS });
	const question: Question = {
		goal: 1,
		id: 1,
		n: 4,
		text: "Which?",
		recommendation: "Left.",
		options: [
			{ id: "1", label: "Left" },
			{ id: "2", label: "Right" },
		],
		state: "open",
		answeredBy: null,
		option: "",
		answer: 0,
	};
	const pressed: string[] = [];
	const wait = Promise.withResolvers<void>();
	page.render(
		<TeamQuestion
			answer={async (_question, option) => {
				pressed.push(option);
				await wait.promise;
				throw new Error("Anna already answered this.");
			}}
			question={question}
		/>,
	);
	await page.user.click(await page.screen.findByRole("button", { name: "Right" }));
	await waitFor(() =>
		assert.ok(
			[...document.querySelectorAll<HTMLButtonElement>("[data-team-option]")].every(({ disabled }) => disabled),
		),
	);
	wait.resolve();
	await page.screen.findByText("Anna already answered this.");
	assert.deepEqual(pressed, ["2"]);
	page.render(
		<TeamQuestion answer={undefined} question={{ ...question, state: "answered", answeredBy: SAM, option: "1" }} />,
	);
	await page.screen.findByText("Sam answered: Left");
});
