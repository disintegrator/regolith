// What comes back to a thread: answers, lines of what failed, and where a follow-up goes. Real servers with real session
// workers; whose answer it is, over every order of entries, is answers.test.ts's.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type Context,
	type Reference,
	type SessionId,
	withTicks,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, person, refused, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { runRoam } from "../../../shared/roam.ts";
import { wordsOf } from "../agent-text.ts";
import type { Message, Settings } from "../contract.ts";
import { Keeper } from "../keeper.ts";
import { formIn } from "../settings.ts";
import { ChannelStore } from "../store.ts";
import { bash, readBy, type Runs, runs, script } from "./runs.ts";

const shared = await runs();
after(() => shared.close());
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

const HAND = { kind: "manual" } as const;
/** A thread's agent and plugin lines, oldest first: an answer's words, or a notice. */
const came = (rows: readonly Message[]) =>
	rows.flatMap(({ kind, parts, notice }) => (kind === "said" ? [] : [notice ?? wordsOf(parts)]));
/** They, once there are `count`, and the run is as `standing`. */
const told = async (root: number, count: number, standing: Parameters<typeof room.standing>[1] = "settled") => {
	await room.replies(root, (rows) => came(rows).length >= count, `${count} answers or lines`);
	await room.standing(root, standing);
	return came(await room.replies(root));
};
const configure = (settings: Partial<Settings>) =>
	r.as(r.by, async (ctx) => withTicks(await r.held(ctx, room.channel), "manage")!.configure(settings, ctx));
/** The channel's messages the agent has read, each as it did. */
const read = async (session: SessionId) =>
	(await r.entries(session)).filter(({ kind }) => kind.endsWith("channels.message")).map(readBy);
const control = (session: SessionId, act: (held: Reference<typeof SessionControl>, ctx: Context) => Promise<unknown>) =>
	r.asServer(async (ctx) => act(await ctx.get(SessionControl, { session }), ctx));
/** Waits until `is`, which has no live value to wait on. */
const soon = async (is: () => Promise<boolean>, what: string) => {
	for (const limit = Date.now() + 4000; !(await is());) {
		assert.ok(Date.now() < limit, what);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
};

describe("an answer", () => {
	it("is posted once, by the handle's agent, and a restart posts it no more", async () => {
		await ownServer();
		const root = await room.post([r.at(await r.handle("builder", ["Done.", "To the owner."])), " go"]);
		assert.deepEqual(await told(root, 1), ["Done."]);
		const { session } = await room.standing(root, "settled");
		const [answer] = await room.replies(root);
		assert.deepEqual(answer?.author, { kind: "agent", session, handle: "builder" });
		assert.equal(answer?.audience, "details");
		const last = (await r.entries(session!)).at(-1)!;
		assert.deepEqual(answer?.answer, {
			session,
			conversation: conversationKey(last.conversationId),
			entry: last.id,
		});
		await r.restart();
		await r.type(session!, "Anything else?");
		// Looked at once more, since it answered: so quickly that its card may never say that it works.
		const run = () => r.asServer(async (ctx) => (await ctx.get(ChannelStore, {})).runOf({ session: session! }, ctx));
		await soon(async () => (await run())!.settledUpTo > last.id, "the run to be looked at");
		assert.deepEqual(await told(root, 1), ["Done."]);
	});

	it("of a helper's result comes although someone wrote in the session, and the ones on the way are skipped", async () => {
		const helper = await r.makeModels(r.project, [bash("sleep 0.6"), "Report."]);
		const model = JSON.stringify({ provider: helper, model: "faux-1", thinking: "off" });
		const builder = await r.handle("builder", [
			script(`return await tools.pi__subagents__tools__spawn({ name: "helper", task: "Help.", model: ${model} })`),
			"I asked a helper.",
			"To the owner.",
			"All done.",
		]);
		const root = await room.post([r.at(builder), " go"]);
		const { session } = await room.run(root, (card) => card.session !== null, "a session");
		const asked = async () => (await r.entries(session!)).some((entry) => readBy(entry) === "I asked a helper.");
		await soon(asked, "the agent asks a helper");
		await r.type(session!, "And I?");
		assert.deepEqual(await told(root, 1), ["All done."]);
	});

	it("to someone in the session stays there, one to both and one after another agent's word are posted", async () => {
		const builder = await r.handle("builder", [
			"To the channel.",
			"To the owner.",
			bash("sleep 0.5"),
			"For both.",
			"So the other says.",
		]);
		const root = await room.post([r.at(builder), " go"]);
		assert.deepEqual(await told(root, 1), ["To the channel."]);
		const { session } = await room.standing(root, "settled");
		await r.type(session!, "And I?");
		await soon(
			async () => readBy((await r.entries(session!)).at(-1)) === "To the owner.",
			"an answer in the session",
		);
		await room.post([r.at(builder), " and that"], { root });
		await r.type(session!, "And mine too");
		assert.deepEqual(await told(root, 2), ["To the channel.", "For both."]);
		const author = { kind: "agent", session: ids.session("other"), name: "Other" } as const;
		await control(session!, (held, ctx) =>
			held.send({ text: "It broke.", author, requestId: "o1", whenBusy: "steer" }, ctx),
		);
		assert.deepEqual(await told(root, 3), ["To the channel.", "For both.", "So the other says."]);
	});

	it("is found more than a hundred entries after its question", async () => {
		const steps = Array.from({ length: 52 }, () => bash("true"));
		const root = await room.post([r.at(await r.handle("builder", [...steps, "At last."])), " go"]);
		assert.deepEqual(await told(root, 1), ["At last."]);
		assert.equal((await room.standing(root, "settled")).waiting, false, "its question was found");
	});

	it("given as a link has no word of it at a page or in the store, and a new setting holds from then on", async () => {
		await configure({ answers: "link" });
		const builder = await r.handle("builder", ["Secret words.", "Open words."]);
		const root = await room.post([r.at(builder), " go"]);
		await told(root, 1);
		const [answer] = await room.replies(root);
		assert.deepEqual([answer?.kind, answer?.parts, answer?.cut], ["answer", [], false]);
		const { session } = await room.standing(root, "settled");
		assert.match((await read(session!))[0]!, /gets a link to your last message here, without its words/);
		const stored = await r.asServer(async (ctx) => {
			const { top, replies, runs: all } = await ctx.get(ChannelStore, {});
			const { channel } = room;
			return [
				await top.of.page({ channel }, 100, ctx),
				await replies.of.page({ channel, root }, 100, ctx),
				await all.of.page({ channel }, 100, ctx),
			];
		});
		assert.ok(!JSON.stringify([stored, answer]).includes("Secret"));
		await configure({ answers: "whole" });
		await room.post([r.at(builder), " again"], { root });
		assert.deepEqual(await told(root, 2), ["", "Open words."]);
	});
});

it("a channel gives answers by where it lives", async () => {
	const everywhere = await r.makeChannel("everyone", r.pi);
	const forms = await r.asServer(async (ctx) => {
		const things = await ctx.get(Things, {});
		return Promise.all([room.channel, everywhere].map((each) => runRoam(formIn(ctx, things, each), ctx)));
	});
	assert.deepEqual(forms, ["folded", "link"]);
});

it("a failure says one line, and a new failure another", async () => {
	const failed = { about: "failed", reason: "model_error" };
	const builder = await r.handle("builder", ["\u0001calls broken"]);
	const root = await room.post([r.at(builder), " go"]);
	assert.deepEqual(await told(root, 1, "failed"), [failed]);
	const { session } = await room.standing(root, "failed");
	// The session's worker says once more where it stands.
	await r.asServer(async (ctx) => (await ctx.get(Keeper, {})).follow({ session: session! }, ctx));
	await room.post([r.at(builder), " again"], { root });
	assert.deepEqual(await told(root, 2, "failed"), [failed, failed]);
});

it("a Stop says one line, and what failed in the session's own talk none", async () => {
	const stopped = { about: "stopped", reason: "aborted" };
	const builder = await r.handle("builder", [bash("sleep 5"), "After all.", "\u0001calls broken"]);
	const root = await room.post([r.at(builder), " go"]);
	const { session } = await room.run(root, (card) => card.session !== null, "a session");
	await soon(async () => (await r.entries(session!)).length > 1, "the agent works");
	await control(session!, (held, ctx) => held.stop({}, ctx));
	assert.deepEqual(await told(root, 1, "stopped"), [stopped]);
	// Told to go on in the session, it still answers the thread.
	await r.type(session!, "Go on");
	assert.deepEqual(await told(root, 2), [stopped, "After all."]);
	await r.type(session!, "And I?");
	await room.standing(root, "failed");
	assert.deepEqual(came(await room.replies(root)), [stopped, "After all."]);
});

it("nothing from before is told of a run that ended when no answers were posted yet", async () => {
	const provider = await r.makeModels(r.project, ["Old.", "\u0001calls broken"]);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const session = await r.as(r.by, async (ctx) => {
		const place = withTicks(await ctx.get(Workspace, { workspace: r.project }), "make")!;
		return (await place.makeWorkspace({ kind: SessionWorkspace.name, name: "go", input: { model } }, ctx)).workspace;
	});
	const author = { kind: "agent", session: ids.session("other"), name: "Other" } as const;
	await control(session as SessionId, (held, ctx) =>
		held.send({ text: "Old question", author, requestId: "old", whenBusy: "steer" }, ctx),
	);
	await soon(async () => readBy((await r.entries(session as SessionId)).at(-1)) === "Old.", "the old answer");
	const by = { person: r.by.person, name: r.by.name };
	const said = {
		channel: room.channel,
		author: { kind: "person", ...by },
		kind: "said",
		parts: ["go"],
		audience: "everyone",
		answer: null,
	} as const;
	await r.asServer(async (ctx) => {
		const store = await ctx.get(ChannelStore, {});
		const run = { channel: room.channel, root: 1 };
		const beginning = { handle: "h", handleName: "builder", startedBy: by, cap: 5 };
		await store.begin({ message: { ...said, parts: ["go"], root: 0 }, beginning }, ctx);
		await store.link({ ...run, session: session as SessionId }, ctx);
		await store.delivered({ ...run, n: 1 }, ctx);
		await store.stand({ session: session as SessionId, standing: "settled", reason: "", told: 0 }, ctx);
		await store.followUp({ ...said, parts: ["and"], root: 1 }, ctx);
	});
	assert.deepEqual(await told(1, 1, "failed"), [{ about: "failed", reason: "model_error" }]);
});

describe("follow-ups", () => {
	it("arrive in the order of their numbers, one right after the start too, each told what the ones before didn't", async () => {
		await configure({ cap: 1 });
		const pat = await person(r.server(), { name: "Pat", in: [r.project], role: "participant" }, context);
		const builder = await r.handle("builder", [bash("sleep 0.3"), "Done.", "Done.", "Done."]);
		const root = await room.post([r.at(builder), " one"]);
		await room.post(["By the way"], { root, who: pat });
		await Promise.all([
			room.post([r.at(builder), " two"], { root, who: pat }),
			room.post([r.at(builder), " three"], { root }),
		]);
		const { session } = await room.standing(root, "settled");
		const got = await read(session!);
		assert.deepEqual(
			got.map((text) => /message="(\d+)">/.exec(text)?.[1]),
			["1", "3", "4"],
		);
		assert.match(got[1]!, /^<sender kind="person" person="[^"]+" name="Pat"/);
		assert.match(got[1]!, /<said by="Pat" message="2">By the way/);
		assert.ok(!got[2]!.includes("thread-so-far"), "it has read all there was");
	});

	it("without the run's handle reach no agent, and are refused to who may not send and where it is archived", async () => {
		const things = await thingsStore(r.server().host, context);
		const vic = await person(r.server(), { name: "Vic", in: [r.project], role: "viewer" }, context);
		await things.setRole(
			{
				workspace: r.project,
				thing: room.channel,
				party: { kind: "person", person: vic.person },
				role: "participant",
				source: HAND,
				by: HAND,
			},
			context,
		);
		const builder = await r.handle("builder", ["Done.", "Again."]);
		const root = await room.post([r.at(builder), " go"]);
		await told(root, 1);
		const { session } = await room.standing(root, "settled");
		const had = await room.replies(root);
		await refused(room.post([r.at(builder), " and"], { root, who: vic }), "forbidden", "mayNotSend");
		// The handle is only a name by now.
		await things.remove({ workspace: r.project, thing: builder }, context);
		await things.setArchived({ parent: r.project, workspace: session!, archived: true }, context);
		await refused(room.post([r.at(builder), " and"], { root }), "invalid", "sessionArchived");
		assert.deepEqual(await room.replies(root), had, "nothing stored");
		await things.setArchived({ parent: r.project, workspace: session!, archived: false }, context);
		await room.post([r.at(builder), " and"], { root });
		assert.deepEqual(await told(root, 2), ["Done.", "Again."]);
	});

	it("that can't be delivered after all are told in the thread, and the run stands as it did", async () => {
		const vic = await person(r.server(), { name: "Vic", in: [r.project], role: "viewer" }, context);
		const builder = await r.handle("builder", ["Done."]);
		const root = await room.post([r.at(builder), " go"]);
		await told(root, 1);
		const { session } = await room.standing(root, "settled");
		// Taken away between the check and the delivery: as the store has it then.
		const n = await r.asServer(async (ctx) =>
			(await ctx.get(ChannelStore, {})).followUp(
				{
					channel: room.channel,
					root,
					author: { kind: "person", person: vic.person, name: vic.name },
					kind: "said",
					parts: ["and that"],
					audience: "everyone",
					answer: null,
				},
				ctx,
			),
		);
		assert.deepEqual(await told(root, 2), ["Done.", { about: "undelivered", reason: "no-send", n, name: "Vic" }]);
		const card = await room.standing(root, "settled");
		assert.equal(card.waiting, false);
		assert.equal((await read(session!)).length, 1);
	});

	it("left on their way are delivered after a restart", async () => {
		await ownServer({ idleMs: 200 });
		const builder = await r.handle("builder", ["Done.", "Again."]);
		const root = await room.post([r.at(builder), " go"]);
		await told(root, 1);
		const { session } = await room.standing(root, "settled");
		await soon(async () => (await r.server().workers(context))[session!] === undefined, "the worker sleeps");
		// Its worker takes longer to start than the server to end.
		await room.post([r.at(builder), " and"], { root });
		const waiting = await r.asServer(async (ctx) => (await ctx.get(ChannelStore, {})).waiting.all.page({}, 10, ctx));
		assert.equal(waiting.items.length, 1);
		await r.restart();
		assert.deepEqual(await told(root, 2), ["Done.", "Again."]);
		assert.equal((await read(session!)).length, 2);
	});
});
