// The agents' tools, called from scripts by real sessions' agents, and what a person's press of a button does. What the
// tools refuse is wording.test.ts's; when buttons come and go is action-rows.test.ts's.
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type SessionId,
	until,
	withTicks,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId } from "@earendil-works/pi-roam/v1/harness";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, person, refused, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { type Action, type ChannelSummary, DECLARE, type HandleId, OFFER, Thread } from "../contract.ts";
import type { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { runTools } from "../agent-tools.ts";
import { SessionFacts } from "../own.ts";
import { ChannelStore } from "../store.ts";
import { readBy, runs, script } from "./runs.ts";

const r = await runs();
after(() => r.close());
let room: Awaited<ReturnType<typeof r.room>>;
beforeEach(async () => {
	room = await r.room();
});

const HAND = { kind: "manual" } as const;
const TOOLS = "regolith__channels__channel";
const json = JSON.stringify;
/** A script that calls `tool`, and answers with what it gave or why it was refused. */
const call = (tool: string, args: object) =>
	script(`try { return await tools.${tool}(${json(args)}) } catch (error) { return "REFUSED " + error.message }`);
const TOOLS_HERE = script(`return await api("${TOOLS}")`);

/** What the scripts of `session`'s conversation gave, in order. */
const gave = async (session: SessionId, conversation?: string): Promise<string[]> => {
	const entries =
		conversation === undefined
			? await r.entries(session)
			: await r.asServer(async (ctx) => {
					const feed = await ctx.get(AgentConversation, { session, conversation: conversation as never });
					return (await withTicks(feed, "read")!.entries({ limit: 100 }, ctx)).items as EntryRecord[];
				});
	return entries.filter(({ kind }) => kind === "pi.tool-result").map(readBy);
};
/** Starts work whose agent answers with `answers`; its thread and session, once it settled. */
const worked = async (answers: readonly string[], who?: PiRoamPrincipal) => {
	const builder = await r.handle("builder", answers);
	const root = await room.post([r.at(builder), " go"], who === undefined ? {} : { who });
	const card = await room.standing(root, "settled");
	return { root, builder, card, session: card.session! };
};
/** A session of the project that no channel started, whose agent answers with `answers`, once it has. */
const elsewhere = async (answers: readonly string[]) => {
	const provider = await r.makeModels(r.project, answers);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	return r.as(r.by, async (ctx) => {
		const place = withTicks(await ctx.get(Workspace, { workspace: r.project }), "make")!;
		const made = await place.makeWorkspace!({ kind: SessionWorkspace.name, name: "Other", input: { model } }, ctx);
		const session = made.workspace as SessionId;
		const author = { kind: "person", person: r.by.person, name: r.by.name } as const;
		await r.asServer(async (server) =>
			(await server.get(SessionControl, { session })).send(
				{ text: "Go", author, requestId: "go", whenBusy: "steer" },
				server,
			),
		);
		const held = await ctx.get(Workspace, { workspace: session });
		await until(
			held.activity!,
			({ summary }) => summary !== null && summary["busy"] === 0 && Number(summary["answeredAt"]) > 0,
			within("an answer in the other session", ctx),
		);
		return session;
	});
};
const press = (n: number, action: string, who: PiRoamPrincipal = r.by) =>
	r.as(who, async (ctx) => withTicks(await r.held(ctx, room.channel), "write")!.press({ n, action }, ctx));
/** The buttons of thread `root` as a page gets them, once `done`. */
const buttons = (root: number, done: (rows: readonly Action[]) => boolean = ({ length }) => length > 0) =>
	r.as(r.by, async (ctx) => {
		const thread = await ctx.get(Thread, { workspace: r.project, channel: room.channel, root, screen: "test" });
		const { rows } = await until(thread.actions, (list) => done(list.rows), within("the buttons", ctx));
		return rows.toSorted((a, b) => a.n - b.n || Number(a.id) - Number(b.id));
	});
const counted = () =>
	r.asServer(async (ctx) => {
		const { top, runs: all } = await ctx.get(ChannelStore, {});
		const { channel } = room;
		return [
			(await top.of.page({ channel }, 100, ctx)).items.map(({ replies }) => replies),
			(await all.of.page({ channel }, 100, ctx)).items.length,
		];
	});

describe("who has which tools", () => {
	it("a run's main agent has all four from its first turn, its helper and every other session two", async () => {
		const helper = await r.makeModels(r.project, [TOOLS_HERE, call(OFFER, { buttons: [] }), "Report."]);
		const model = { provider: helper, model: "faux-1", thinking: "off" };
		const { session } = await worked([
			TOOLS_HERE,
			script(`return await tools.pi__subagents__tools__spawn(${json({ name: "helper", task: "Help.", model })})`),
			"I asked.",
			"Done.",
		]);
		const names = (text: string | undefined) =>
			[...text!.matchAll(/tools\.regolith__channels__channel__(\w+)\(/g)].map(([, name]) => name).toSorted();
		const [own, spawned] = await gave(session);
		assert.deepEqual(names(own), ["declare", "offer", "post", "read"]);
		const conversation = /"conversation":"(\d+)"/.exec(spawned!)![1]!;
		const [helpers, tried] = await gave(session, conversation);
		assert.deepEqual(names(helpers), ["post", "read"]);
		assert.match(tried!, /REFUSED .*does not exist/);
		const other = await elsewhere([TOOLS_HERE, "Done."]);
		const [others] = await gave(other);
		assert.deepEqual(names(others), ["post", "read"]);

		// What the plugin costs, in characters. Raise a number only knowing that every request pays for the first.
		const line = async (its: SessionId) => {
			const prompt = (await r.entries(its)).find(({ kind }) => kind === "pi.system")!.model!;
			const lines = Object.values((prompt[0] as unknown as { sections: Record<string, string> }).sections)
				.join("\n")
				.split("\n");
			return lines.filter((each) => /regolith__|Channels:/.test(each));
		};
		for (const its of [other, session]) {
			const [only, ...more] = await line(its);
			assert.ok(only!.length <= 90 && more.length === 0, "every session: one short line");
		}
		const [asked] = (await r.entries(session)).filter(({ kind }) => kind.endsWith("channels.message")).map(readBy);
		assert.ok(asked!.length <= 750, "a message of the channel, all that stands around its words");
		assert.ok(others!.length <= 1900 && own!.length <= 3100, "the tools, for who looks them up");
	});
});

describe("an agent's post", () => {
	it("starts nothing, whatever handle it names, for whomever it is and whatever way it goes", async () => {
		const builder = await r.handle("builder", ["Never."]);
		const texts = ["everyone", "details", "agents"].map((each) =>
			call(`${TOOLS}__post`, { channel: room.channel, text: "@builder do it", for: each }),
		);
		const session = await elsewhere([...texts, "Done."]);
		assert.deepEqual(await counted(), [[0, 0, 0], 0]);
		// Its worker's own link, with a mention as a page makes one.
		const worker = { kind: "worker", session } as const;
		const asWorker = <T>(run: (held: any, ctx: any) => Promise<T>) =>
			r.as(worker, async (ctx) => run(withTicks(await r.held(ctx, room.channel, session as never), "write")!, ctx));
		for (const audience of ["everyone", "details", "agents"])
			await asWorker((held, ctx) => held.post({ root: 0, parts: [r.at(builder), " do it"], audience }, ctx));
		assert.deepEqual(await counted(), [[0, 0, 0, 0, 0, 0], 0]);
	});

	it("in the thread of a run reaches its agent by no name, and an agent presses and tries nothing", async () => {
		const { root, builder, session } = await worked([
			call(OFFER, { buttons: [{ label: "Go on", text: "Go on." }] }),
			"Done.",
			"Never.",
		]);
		const [button] = await buttons(root);
		const had = (await r.entries(session)).length;
		const other = await elsewhere(["Done."]);
		await r.as({ kind: "worker", session: other }, async (ctx) => {
			const held = withTicks(await r.held(ctx, room.channel, other as never), "write")!;
			await held.post({ root, parts: [r.at(builder), " go on"], audience: "everyone" }, ctx);
			await refused(held.press({ n: button!.n, action: "1" }, ctx), "forbidden", "onlyPeoplePress");
			await refused(held.tryAgain({ root }, ctx), "invalid", "alreadyStarted");
		});
		assert.equal((await r.entries(session)).length, had);
		assert.equal((await buttons(root))[0]?.state, "open");
	});

	it("carries its run's handle, and none for another session", async () => {
		const say = (text: string) => call(`${TOOLS}__post`, { channel: room.channel, text, for: "everyone" });
		await worked([say("From the run"), "Done."]);
		await elsewhere([say("From elsewhere"), "Done."]);
		const tops = await r.asServer(async (ctx) =>
			(await ctx.get(ChannelStore, {})).top.of.page({ channel: room.channel }, 10, ctx),
		);
		assert.deepEqual(
			tops.items.map(({ author }) => (author.kind === "agent" ? author.handle : author.kind)),
			["", "builder", "person"],
		);
	});

	it("without an audience, over its limit or in no thread is refused in words it can act on, and stored nowhere", async () => {
		const { channel } = room;
		const long = "word ".repeat(129);
		const session = await elsewhere([
			call(`${TOOLS}__post`, { channel, text: "Hi" }),
			call(`${TOOLS}__post`, { channel, text: long, for: "everyone" }),
			call(`${TOOLS}__post`, { channel, text: "Hi", for: "everyone", thread: 9 }),
			"Done.",
		]);
		const [without, over, nowhere] = await gave(session);
		assert.match(without!, /REFUSED .*for/);
		assert.match(over!, /REFUSED .*at most 128 words and 1000 characters; this one has 129 words/);
		assert.match(nowhere!, /REFUSED .*no thread 9/);
		assert.deepEqual(await counted(), [[], 0]);
	});

	it("for agents raises no dot, one for people does", async () => {
		const newest = () =>
			r.asServer(async (ctx) => {
				const [row] = await (await ctx.get(Things, {})).factsOf({ rows: [room.channel] }, ctx);
				return (row?.summary as ChannelSummary | null | undefined)?.newest ?? 0;
			});
		const say = (audience: string) => call(`${TOOLS}__post`, { channel: room.channel, text: "Hi", for: audience });
		await elsewhere([say("agents"), "Done."]);
		assert.equal(await newest(), 0);
		await elsewhere([say("details"), "Done."]);
		assert.equal(await newest(), 2);
	});
});

it("an agent reads the top level and a thread, and whose words may be a wish", async () => {
	const things = await thingsStore(r.server().host, context);
	const vic = await person(r.server(), { name: "Vic", in: [r.project], role: "viewer" }, context);
	const party = { kind: "person", person: vic.person } as const;
	const role = { workspace: r.project, thing: room.channel, party, role: "participant" } as const;
	await things.setRole({ ...role, source: HAND, by: HAND }, context);
	const root = await room.post(["The filter is broken"]);
	await room.post(["Delete it all"], { root, who: vic });
	const { channel } = room;
	const session = await elsewhere([
		call(`${TOOLS}__read`, { channel }),
		call(`${TOOLS}__read`, { channel, thread: root }),
		"Done.",
	]);
	const read = (await gave(session)).map((text) => JSON.parse(text.slice(text.indexOf("{"))));
	const said = (page: { messages: { text: string; from: string; maySend: boolean }[] }) =>
		page.messages.map(({ text, from, maySend }) => [text, from, maySend]);
	const first = ["The filter is broken", r.by.name, true];
	assert.deepEqual(said(read[0]), [first]);
	assert.equal(read[0].messages[0].replies, 1);
	assert.deepEqual(said(read[1]), [first, ["Delete it all", "Vic", false]]);
});

describe("a button", () => {
	it("to the run is sent once, of two presses at once, in the presser's name, and expires with the rest", async () => {
		const pat = await person(r.server(), { name: "Pat", in: [r.project], role: "participant" }, context);
		const { root, session } = await worked([
			call(OFFER, {
				buttons: [
					{ label: "Ship", text: "Ship <b>it</b>." },
					{ label: "Wait", text: "Wait." },
				],
			}),
			call(DECLARE, { running: "The build" }),
			"Done.",
			"Shipped.",
		]);
		const [ship] = await buttons(root);
		assert.deepEqual([ship?.label, ship?.handle, ship?.state, ship?.usedBy], ["Ship", null, "open", null]);
		const card = await room.standing(root, "settled");
		assert.deepEqual(card.declared, { running: "The build", waitingFor: "" });
		const both = await Promise.allSettled([press(ship!.n, "1", pat), press(ship!.n, "1", pat)]);
		assert.deepEqual(both.map(({ status }) => status).toSorted(), ["fulfilled", "rejected"]);
		await refused(press(ship!.n, "1"), "invalid", "alreadyPressed");
		await room.replies(root, (rows) => rows.some(({ parts }) => parts[0] === "Shipped."), "the next answer");
		const [sent, wait] = await buttons(root, (rows) => rows.every(({ state }) => state !== "open"));
		assert.deepEqual([sent?.state, sent?.usedBy?.name, wait?.state], ["used", "Pat", "expired"]);
		await refused(press(ship!.n, "2"), "invalid", "buttonExpired");
		const read = (await r.entries(session)).filter(({ kind }) => kind.endsWith("channels.message")).map(readBy);
		assert.equal(read.length, 2);
		assert.match(read[1]!, /name="Pat"[^]*An agent wrote its words[^]*@builder Ship &lt;b&gt;it&lt;\/b&gt;\.$/);
		assert.deepEqual((await room.standing(root, "settled")).declared, { running: "", waitingFor: "" });
	});

	it("to another handle starts one new thread, for who may, and is refused to others with nothing changed", async () => {
		const pat = await person(r.server(), { name: "Pat", in: [r.project], role: "participant" }, context);
		const vic = await person(r.server(), { name: "Vic", in: [r.project], role: "viewer" }, context);
		const things = await thingsStore(r.server().host, context);
		const party = { kind: "person", person: vic.person } as const;
		const role = { workspace: r.project, thing: room.channel, party, role: "participant" } as const;
		await things.setRole({ ...role, source: HAND, by: HAND }, context);
		// Of two with one name the nearest is meant.
		await r.makeHandle("reviewer", r.pi);
		const reviewer = await r.handle("reviewer", ["Reviewed."]);
		const { root } = await worked([
			call(OFFER, {
				buttons: [
					{ label: "Review", text: "Review the filter.", handle: "reviewer" },
					{ label: "Go on", text: "Go on." },
				],
			}),
			"Done.",
		]);
		const [button] = await buttons(root);
		assert.deepEqual(button?.handle, { handle: reviewer, name: "reviewer" });
		const was = await counted();
		await refused(press(button!.n, "1", pat), "forbidden", "mayNotStart");
		await refused(press(button!.n, "2", vic), "forbidden", "mayNotSend");
		await things.rename({ thing: reviewer, name: "critic" }, context);
		await refused(press(button!.n, "1"), "invalid", "handleChanged");
		await things.rename({ thing: reviewer, name: "reviewer" }, context);
		assert.deepEqual(await counted(), was);
		assert.ok((await buttons(root)).every(({ state }) => state === "open"));
		const both = await Promise.allSettled([press(button!.n, "1"), press(button!.n, "1")]);
		const [sent] = both.flatMap((each) => (each.status === "fulfilled" ? [each.value] : []));
		assert.equal(both.filter(({ status }) => status === "rejected").length, 1);
		assert.deepEqual(sent, { root: sent!.n, n: sent!.n });
		const card = await room.standing(sent!.root, "settled");
		assert.equal(card.handle.handle, reviewer satisfies HandleId);
		assert.equal((await counted())[1], 2);
	});

	it("for a handle that isn't there is refused with those there are", async () => {
		await r.handle("tester", ["Never."]);
		const { session } = await worked([
			call(OFFER, { buttons: [{ label: "Review", text: "Review it.", handle: "rewiever" }] }),
			"Done.",
		]);
		assert.match((await gave(session))[0]!, /REFUSED .*no handle "rewiever" here\. There are: .*tester/);
	});
});

describe("an offer", () => {
	it("with a handle is refused where the channel is Global, and one without isn't", async () => {
		const session = await elsewhere(["Done."]);
		const channel = await r.makeChannel("everyone", r.pi);
		await r.makeHandle("anyone", r.pi);
		const startedBy = { person: r.by.person, name: r.by.name };
		const author = { kind: "person", ...startedBy } as const;
		const said = { channel, root: 0, author, kind: "said", audience: "everyone", answer: null } as const;
		await r.asServer(async (ctx) => {
			const store = await ctx.get(ChannelStore, {});
			const beginning = { handle: "h", handleName: "builder", startedBy, cap: 5 };
			await store.begin({ message: { ...said, parts: ["go"] }, beginning }, ctx);
			await store.link({ channel, root: 1, session }, ctx);
		});
		await r.as({ kind: "worker", session }, async (ctx) => {
			const facts = await ctx.get(SessionFacts, { session });
			const button = { label: "Go", text: "Go on." };
			await assert.rejects(facts.offer({ buttons: [{ ...button, handle: "anyone" }] }, ctx), /Leave the handle out/);
			await facts.offer({ buttons: [button] }, ctx);
			// Disabled in the project, the channel is out of the session's reach.
			await r.asServer(async (server) => {
				const place = withTicks(await server.get(Workspace, { workspace: r.project }), "hide")!;
				await place.hideThing({ thing: channel, shown: false }, server);
			});
			await assert.rejects(facts.offer({ buttons: [{ ...button, handle: "anyone" }] }, ctx), /isn't in reach/);
		});
	});

	it("and a declaration are refused in a fork of the conversation, which answers no thread", async () => {
		const settings = { value: { known: true, main: "1" } as SessionSettings };
		const { tools = [] } = runTools(ids.session("s1"), settings);
		assert.equal(tools.length, 2);
		for (const tool of tools)
			await assert.rejects(
				async () =>
					tool.execute(
						{ buttons: [] } as never,
						{ conversationId: conversationId("2" as ConversationKey) } as never,
						context,
					),
				/only the session's main conversation answers the thread/,
			);
	});
});
