// Where a run stands as its session goes on, and what is made of a worker that dies, a restart, and a session that is
// put away or removed. Real servers with real session workers: what the plugin follows is theirs.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type Context,
	Request,
	RequestInbox,
	SelectionList,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { ids, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { ChannelsBelow, type RunCard } from "../contract.ts";
import { Keeper } from "../keeper.ts";
import { SessionFacts } from "../own.ts";
import { ChannelStore } from "../store.ts";
import { bash, type Runs, runs, script } from "./runs.ts";

const shared = await runs();
after(() => shared.close());
/** The server of the case: the file's, or one of its own that it restarts or whose workers sleep early. */
let r: Runs = shared;
let room: Awaited<ReturnType<Runs["room"]>>;
beforeEach(async () => {
	r = shared;
	room = await r.room();
});
afterEach(async () => {
	if (r !== shared) await r.close();
});
const ownServer = async (options?: Parameters<typeof runs>[0]) => {
	r = await runs(options);
	room = await r.room();
};

const ASKS = script(`return await tools.pi__things__workspace__ask({ question: "Ship it?", choices: ["Yes", "No"] })`);

/** Starts work whose model answers with `answers`; its thread. */
const started = async (answers: readonly string[]) => room.post([r.at(await r.handle("builder", answers)), " go"]);
/** Answers the question the owner is asked, once it is. */
const answered = (text: string) =>
	r.as(r.by, async (ctx) => {
		const inbox = await ctx.get(RequestInbox, {});
		for (;;) {
			const now = inbox.revision.value;
			const [row] = (await inbox.actionablePage({ limit: 1 }, ctx)).rows;
			if (row !== undefined)
				return (await ctx.get(Request, { request: row.request })).answer!({ answer: { text } }, ctx);
			await until(inbox.revision, (next) => next !== now, within("a question", ctx));
		}
	});
/** How many runs the channel's row says wait for someone, once `wanted`. */
const needsYou = (wanted: number) =>
	r.as(r.by, async (ctx) => {
		const { list } = await ctx.get(SelectionList, {
			screen: "s",
			selection: ChannelsBelow.name,
			workspace: r.project,
		});
		await until(
			list,
			({ rows }) => rows.find(({ row }) => row === room.channel)?.summary?.["needsYou"] === wanted,
			within(`${wanted} to wait`, ctx),
		);
	});
const workerOf = async (session: SessionId, ctx: Context = context) => (await r.server().workers(ctx))[session];

it("a question to a person needs them, on the card and in the channel's row, until it is answered", async () => {
	const root = await started([ASKS, "I asked.", "Shipped."]);
	const recorded = await room.record(root);
	const card = await room.standing(root, "needs-you");
	assert.equal(card.questions, 1);
	await needsYou(1);
	await answered("Yes");
	await room.standing(root, "settled");
	await needsYou(0);
	// What the agent does with the answer may be over before the card says that it works.
	const seen = (await recorded.stop()).filter((each) => each !== "starting" && each !== "working");
	assert.deepEqual(seen, ["needs-you", "settled"]);
});

it("a helper that works on after the main agent's answer keeps the run at work", async () => {
	const helper = await r.makeModels(r.project, [bash("sleep 0.6"), "Report."]);
	const model = JSON.stringify({ provider: helper, model: "faux-1", thinking: "off" });
	const root = await started([
		script(`return await tools.pi__subagents__tools__spawn({ name: "helper", task: "Help.", model: ${model} })`),
		"I asked a helper.",
		"All done.",
	]);
	const recorded = await room.record(root);
	const card = await room.standing(root, "settled");
	assert.deepEqual(
		(await recorded.stop()).filter((each) => each !== "starting"),
		["working", "settled"],
	);
	assert.match(JSON.stringify((await r.entries(card.session!)).at(-1)), /All done\./);
});

it("a model's failure and a Stop are said with their reasons, and an overloaded one is waited for", async () => {
	// The test provider throws at a script that is no JSON, and Pi Roam reads the error's words.
	const failed = await room.standing(await started(["\u0001calls broken"]), "failed");
	assert.deepEqual([failed.reason, failed.waiting], ["model_error", false]);
	const root = await started(["\u0001calls overloaded_error 529 rate limit"]);
	const waits = await room.run(root, ({ wakesAt }) => wakesAt !== null, "a wake");
	assert.equal(waits.standing, "working");
	await r.asServer(async (ctx) => (await ctx.get(SessionControl, { session: waits.session! })).stop({}, ctx));
	assert.equal((await room.standing(root, "stopped")).reason, "aborted");
});

it("a worker killed at work is noticed, and the run finishes", async () => {
	const root = await started([bash("sleep 0.5"), "After all."]);
	const { session } = await room.run(root, (card) => card.standing === "working" && card.session !== null, "work");
	const state = await r.asServer(async (ctx) => {
		const { facts } = await ctx.get(SessionFacts, { session: session! });
		await until(facts, (now) => now?.active === true, within("the worker at work", ctx));
		return workerOf(session!, ctx);
	});
	assert.ok(state !== undefined && "pid" in state);
	process.kill(state.pid, "SIGKILL");
	await room.standing(root, "settled");
	assert.match(JSON.stringify(await r.entries(session!)), /After all\./);
});

it("an open channel starts no worker, and reading a settled session has it read once", async () => {
	// Shorter than the quiet a run is given before its session is read.
	await ownServer({ idleMs: 50 });
	const root = await started(["Fixed."]);
	const { session } = await room.standing(root, "settled");
	const asleep = async () => {
		const limit = Date.now() + 4000;
		while ((await workerOf(session!)) !== undefined) {
			assert.ok(Date.now() < limit, "the worker sleeps");
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	};
	await asleep();
	await room.run(root, () => true, "the run");
	assert.equal(await workerOf(session!), undefined);
	const told = () =>
		r.asServer(async (ctx) => {
			const { items } = await (await ctx.get(ChannelStore, {})).facts.of.page({ session: session! }, 1, ctx);
			return items[0]?.told;
		});
	const before = await told();
	await r.entries(session!);
	await asleep();
	assert.equal(await told(), before, "a worker that only started tells nothing new");
});

it("a server that starts again leaves no run at its start, and goes on with a question that is open", async () => {
	await ownServer();
	const root = await started([ASKS, "I asked.", "Shipped."]);
	await room.standing(root, "needs-you");
	const builder = await r.handle("late", ["Fixed."]);
	await r.asServer(async (ctx) => {
		const author = { person: r.by.person, name: r.by.name };
		await (
			await ctx.get(ChannelStore, {})
		).begin(
			{
				message: {
					channel: room.channel,
					root: 0,
					author: { kind: "person", ...author },
					kind: "said",
					parts: ["go"],
					audience: "everyone",
					answer: null,
				},
				beginning: { handle: builder, handleName: "late", startedBy: author, cap: 5 },
			},
			ctx,
		);
	});
	await r.restart();
	assert.equal((await room.standing(root + 1, "could-not-start")).reason, "interrupted");
	await needsYou(1);
	await answered("Yes");
	await room.standing(root, "settled");
});

it("a server that starts again settles a run whose worker's last word was lost with the one before", async () => {
	await ownServer();
	const root = await started(["Fixed."]);
	const { session } = await room.standing(root, "settled");
	await r.asServer(async (ctx) => {
		// As the store stood before that word: the session is idle, and nothing starts its worker by itself.
		const store = await ctx.get(ChannelStore, {});
		const now = { active: true, wakeAt: null, open: [], at: ids.epochMs(1), worked: true };
		await store.tell({ session: session!, incarnation: "before", now }, ctx);
		const [facts] = (await store.facts.of.page({ session: session! }, 1, ctx)).items;
		await store.stand({ session: session!, standing: "working", reason: "0 0", told: facts!.told }, ctx);
	});
	await room.standing(root, "working");
	await r.restart();
	await room.standing(root, "settled");
});

it("a run whose session was removed while nobody watched is gone", async () => {
	const session = ids.session("01900000-0000-7000-8000-000000000009");
	const root = await r.asServer(async (ctx) => {
		const store = await ctx.get(ChannelStore, {});
		const by = { person: r.by.person, name: r.by.name };
		const author = { kind: "person", ...by } as const;
		const said = { channel: room.channel, author, kind: "said", parts: ["go"], audience: "everyone" } as const;
		const message = { ...said, parts: ["go"], root: 0, answer: null };
		const beginning = { handle: "h", handleName: "builder", startedBy: by, cap: 5 };
		await store.begin({ message, beginning }, ctx);
		await store.link({ channel: room.channel, root: 1, session }, ctx);
		await store.delivered({ channel: room.channel, root: 1, n: 1 }, ctx);
		await (await ctx.get(Keeper, {})).follow({ session }, ctx);
		return 1;
	});
	await room.standing(root, "gone");
});

it("an archived session stands still, one restored goes on, and a removed one is gone with its facts", async () => {
	const root = await started([bash("sleep 0.8"), "After all."]);
	const { session } = await room.run(root, (card) => card.standing === "working", "work");
	const things = await thingsStore(r.server().host, context);
	const put = (archived: boolean) => things.setArchived({ parent: r.project, workspace: session!, archived }, context);
	await put(true);
	const card: RunCard = await room.standing(root, "stopped");
	assert.equal(card.reason, "archived");
	await put(false);
	await r.entries(session!);
	await room.standing(root, "settled");
	await things.removeWorkspace({ workspace: session! }, context);
	await room.standing(root, "gone");
	const facts = await r.asServer(async (ctx) =>
		(await ctx.get(ChannelStore, {})).facts.of.page({ session: session! }, 1, ctx),
	);
	assert.deepEqual(facts.items, []);
});
