// What is stored of runs: the cap, who is first in a thread, and that nothing comes back to a channel that is gone.
// `kindServer`: the store alone, without a session.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type PersonId, type Reference } from "@earendil-works/pi-roam/v1";
import { ids, type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { type ChannelId, ChannelKind, PAGE } from "../contract.ts";
import { channelsPlugin } from "../plugin.ts";
import channelsServer from "../server.ts";
import { ChannelStore, lineOf } from "../store.ts";

const ANN = { person: "p1" as PersonId, name: "Ann" };
const SESSION = ids.session("01900000-0000-7000-8000-000000000001");

let k: KindServer<typeof ChannelKind>;
let channel: ChannelId;
beforeEach(async () => {
	const root = fileURLToPath(new URL("../", import.meta.url));
	k = await kindServer({ name: channelsPlugin.name, root, server: channelsServer }, ChannelKind, context);
	channel = await k.thingIn(k.pi, "general");
});
afterEach(() => k.close());

type Store = Reference<typeof ChannelStore>;
const store = <T>(run: (held: Store, ctx: Parameters<Store["newest"]>[1]) => Promise<T>): Promise<T> =>
	k.host.root(async (ctx) => run(await ctx.get(ChannelStore, {}), ctx), context);
const message = (root: number) => ({
	channel,
	root,
	author: { kind: "person", ...ANN } as const,
	kind: "said" as const,
	parts: ["go"],
	audience: "everyone" as const,
	answer: null,
});
const begin = (root = 0, cap = 5) =>
	store((held, ctx) =>
		held.begin(
			{ message: message(root), beginning: { handle: "h", handleName: "builder", startedBy: ANN, cap } },
			ctx,
		),
	);
const cards = () => store(async (held, ctx) => (await held.runs.of.page({ channel }, 100, ctx)).items);
const messages = () => store(async (held, ctx) => (await held.top.of.page({ channel }, 100, ctx)).items.length);

it("a channel takes five runs at once, and the sixth is stored with neither run nor message", async () => {
	const begun = await Promise.all(Array.from({ length: 7 }, () => begin()));
	assert.deepEqual(begun.map((each) => (each.kind === "begun" ? each.kind : each.why)).toSorted(), [
		...Array.from({ length: 5 }, () => "begun"),
		"full",
		"full",
	]);
	assert.deepEqual([(await cards()).length, await messages()], [5, 5]);
	await store((held, ctx) => held.couldNotStart({ channel, root: 1, reason: "refused" }, ctx));
	assert.equal((await begin()).kind, "begun", "one that could not start takes no place");
});

it("a thread has one run: of two at once the second is told so", async () => {
	await store((held, ctx) => held.add(message(0), ctx));
	const both = await Promise.all([begin(1), begin(1)]);
	assert.deepEqual(both, [
		{ kind: "begun", n: 2 },
		{ kind: "not", why: "has-run" },
	]);
	assert.deepEqual(
		(await cards()).map(({ root, startedWith }) => [root, startedWith]),
		[[1, 2]],
	);
});

it("a run that could not start begins again once, under the cap", async () => {
	await begin();
	const again = (cap: number) => store((held, ctx) => held.beginAgain({ channel, root: 1, cap }, ctx));
	assert.equal(await again(5), "not-waiting");
	await store((held, ctx) => held.couldNotStart({ channel, root: 1, reason: "refused" }, ctx));
	await begin();
	assert.equal(await again(1), "full");
	assert.deepEqual(await Promise.all([again(2), again(2)]), ["begun", "not-waiting"]);
});

it("where a run stands is not written by facts older than the last ones told", async () => {
	await begin();
	const stand = (told: number) =>
		store((held, ctx) => held.stand({ session: SESSION, standing: "settled", reason: "", told }, ctx));
	await store(async (held, ctx) => {
		await held.link({ channel, root: 1, session: SESSION }, ctx);
		await held.queue({ channel, root: 1, n: 1, whenBusy: "followUp" }, ctx);
		await held.delivered({ channel, root: 1, n: 1 }, ctx);
		const now = { active: true, wakeAt: null, open: [], at: ids.epochMs(1), worked: true };
		await held.tell({ session: SESSION, incarnation: "i", now }, ctx);
	});
	assert.equal(await stand(0), false);
	assert.equal((await cards())[0]?.standing, "working");
	assert.equal(await stand(1), true);
	assert.equal((await cards())[0]?.standing, "settled");
});

it("a message the agent hasn't read waits on the card once the run is over, and only then", async () => {
	await begin();
	const waits = async (standing: "working" | "settled" | "stopped") => {
		await store((held, ctx) => held.stand({ session: SESSION, standing, reason: "", told: 0 }, ctx));
		return (await cards())[0]?.waiting;
	};
	await store(async (held, ctx) => {
		await held.link({ channel, root: 1, session: SESSION }, ctx);
		await held.queue({ channel, root: 1, n: 1, whenBusy: "followUp" }, ctx);
		await held.delivered({ channel, root: 1, n: 1 }, ctx);
	});
	assert.deepEqual([await waits("working"), await waits("settled"), await waits("stopped")], [false, true, true]);
	const end = {
		session: SESSION,
		standing: "stopped",
		reason: "",
		told: 0,
		answeredUpTo: 0,
		newest: 0,
		posts: [],
	} as const;
	await store((held, ctx) => held.conclude({ ...end, posts: [], takenUp: 1 }, ctx));
	assert.equal((await cards())[0]?.waiting, false);
});

it("older messages come with their runs", async () => {
	const all = PAGE + 5;
	for (let n = 0; n < all; n++) await begin(0, all);
	const reader = await k.person("Ben");
	await k.holding(reader, k.pi, channel, async (ref, ctx) => {
		const lists = [await ref.messages!.watch(ctx), await ref.runs!.watch(ctx)];
		const loaded = () => [ref.messages!.value.rows.length, ref.runs!.value.rows.length];
		assert.deepEqual(loaded(), [PAGE, PAGE]);
		await ref.more!({}, ctx);
		assert.deepEqual(loaded(), [all, all]);
		for (const list of lists) await list.stop();
	});
});

it("a channel deleted while a run starts gets no rows back", async () => {
	await begin();
	const left = await store(async (held, ctx) => {
		await held.clear({ channel }, ctx);
		await held.link({ channel, root: 1, session: SESSION }, ctx);
		await held.queue({ channel, root: 1, n: 1, whenBusy: "followUp" }, ctx);
		await held.couldNotStart({ channel, root: 1, reason: "refused" }, ctx);
		await held.delivered({ channel, root: 1, n: 1 }, ctx);
		await held.notDelivered({ channel, root: 1, n: 1, reason: "no-send" }, ctx);
		await held.stand({ session: SESSION, standing: "settled", reason: "", told: 0 }, ctx);
		const now = { active: true, wakeAt: null, open: [], at: ids.epochMs(1), worked: true };
		await held.tell({ session: SESSION, incarnation: "i", now }, ctx);
		return {
			facts: (await held.facts.of.page({ session: SESSION }, 1, ctx)).items,
			waiting: (await held.waiting.all.page({}, 1, ctx)).items,
		};
	});
	assert.deepEqual([await cards(), await messages(), left], [[], 0, { facts: [], waiting: [] }]);
});

it("the thread handed over is its newest hundred messages, and how many more there are", async () => {
	await store(async (held, ctx) => {
		for (let n = 1; n <= 105; n++) await held.add(message(n === 1 ? 0 : 1), ctx);
	});
	await begin(1);
	const letter = await store(async (held, ctx) => {
		await held.link({ channel, root: 1, session: SESSION }, ctx);
		await held.queue({ channel, root: 1, n: 106, whenBusy: "followUp" }, ctx);
		return held.letter({ session: SESSION }, ctx);
	});
	assert.deepEqual(
		[letter?.before.length, letter?.before[0]?.n, letter?.before.at(-1)?.n, letter?.earlier],
		[100, 6, 105, 5],
	);
});

const running = () =>
	store(async (held, ctx) => {
		await held.link({ channel, root: 1, session: SESSION }, ctx);
		await held.queue({ channel, root: 1, n: 1, whenBusy: "followUp" }, ctx);
		await held.delivered({ channel, root: 1, n: 1 }, ctx);
	});
const line = (entry: number) => ({ entry, post: lineOf({ about: "failed", reason: "model_error" }) });
const end = {
	session: SESSION,
	standing: "failed",
	reason: "model_error",
	told: 0,
	answeredUpTo: 0,
	newest: 0,
	takenUp: 0,
} as const;
const conclude = (over: Partial<Parameters<Store["conclude"]>[0]>) =>
	store((held, ctx) => held.conclude({ ...end, posts: [], ...over }, ctx));
const replies = () => store(async (held, ctx) => (await held.replies.of.page({ channel, root: 1 }, 100, ctx)).items);
const followUp = () => store((held, ctx) => held.followUp(message(1), ctx));
const next = () => store(async (held, ctx) => (await held.letter({ session: SESSION }, ctx))?.n);

it("what a session said is told once, however often and by how many it is seen", async () => {
	await begin();
	await running();
	await Promise.all([conclude({ posts: [line(5)] }), conclude({ posts: [line(5)] })]);
	await conclude({ posts: [line(5), line(7), line(9)] });
	assert.deepEqual(
		(await replies()).map(({ n }) => n),
		[4, 3, 2],
	);
	assert.equal((await store(async (held, ctx) => (await held.top.of.page({ channel }, 1, ctx)).items))[0]?.replies, 3);
	const run = await store((held, ctx) => held.runOf({ session: SESSION }, ctx));
	assert.deepEqual([run?.posted, run?.settledUpTo], [9, 0]);
});

it("nothing is told by old facts, while a message is on its way, or to a channel that is gone", async () => {
	await begin();
	await running();
	assert.equal(await conclude({ told: 7, posts: [line(5)] }), false);
	await followUp();
	assert.equal(await conclude({ posts: [line(5)] }), true);
	assert.deepEqual([(await replies()).map(({ kind }) => kind), (await cards())[0]?.standing], [["said"], "working"]);
	await store((held, ctx) => held.clear({ channel }, ctx));
	await conclude({ posts: [line(5)] });
	assert.equal((await replies()).length, 0);
});

it("a follow-up to a run that starts waits for the message that starts it, also through another try", async () => {
	await begin();
	await store((held, ctx) => held.link({ channel, root: 1, session: SESSION }, ctx));
	assert.deepEqual([await followUp(), await followUp(), await next()], [2, 3, undefined]);
	await store((held, ctx) => held.couldNotStart({ channel, root: 1, reason: "interrupted" }, ctx));
	assert.deepEqual([await next(), await followUp()], [undefined, "not-started"]);
	await store((held, ctx) => held.beginAgain({ channel, root: 1, cap: 5 }, ctx));
	await store((held, ctx) => held.queue({ channel, root: 1, n: 1, whenBusy: "followUp" }, ctx));
	for (const n of [1, 2, 3]) {
		assert.equal(await next(), n);
		await store((held, ctx) => held.delivered({ channel, root: 1, n }, ctx));
	}
	assert.equal(await next(), undefined);
});

it("a follow-up takes no place under the cap, and has a run at work again", async () => {
	await begin();
	await running();
	await conclude({});
	await begin();
	assert.equal((await begin(0, 1)).kind, "not");
	assert.equal(typeof (await followUp()), "number");
	assert.equal((await cards()).find(({ root }) => root === 1)?.standing, "working");
});

it("the thread handed over holds nothing the session's own agents said nor the plugin's lines, and counts none", async () => {
	await begin();
	await running();
	await conclude({ posts: [line(5)] });
	await store((held, ctx) => held.add(message(1), ctx));
	const author = { kind: "agent", session: SESSION, handle: "builder" } as const;
	await store((held, ctx) => held.add({ ...message(1), author }, ctx));
	await followUp();
	const letter = await store((held, ctx) => held.letter({ session: SESSION }, ctx));
	assert.deepEqual([letter?.before.map(({ n }) => n), letter?.earlier], [[3], 0]);
});

it("a worker that only starts has no run looked at, and one that worked since has, however short", async () => {
	await begin();
	await running();
	const later = (await cards())[0]!.since + 1;
	const idle = { active: false, wakeAt: null, open: [], at: ids.epochMs(later), worked: false };
	const tell = (now: Partial<typeof idle> = {}, incarnation = "next") =>
		store((held, ctx) => held.tell({ session: SESSION, incarnation, now: { ...idle, ...now } }, ctx));
	const told = () =>
		store(async (held, ctx) => (await held.facts.of.page({ session: SESSION }, 1, ctx)).items[0]?.told);
	assert.deepEqual([await tell(), await tell(), await told()], [true, false, 1], "the first says what nobody knew");
	assert.equal(await conclude({ told: 1 }), true, "the read that started it still counts");
	assert.equal(await tell(), false);
	assert.deepEqual([await tell({ worked: true }), await told()], [true, 2]);
	await followUp();
	await store((held, ctx) => held.delivered({ channel, root: 1, n: 2 }, ctx));
	await store((held, ctx) => held.shut({ session: SESSION }, ctx));
	assert.equal(await tell(), true, "once restored, nobody else has it followed");
});

it("a worker that only starts is heard once when its run was set to work since its last word", async () => {
	await begin();
	await running();
	const tell = (at: number) =>
		store((held, ctx) => {
			const now = { active: false, wakeAt: null, open: [], at: ids.epochMs(at), worked: false };
			return held.tell({ session: SESSION, incarnation: "i", now }, ctx);
		});
	await tell((await cards())[0]!.since);
	await conclude({ told: 1 });
	// The run is at work again since later than the worker's last word.
	await new Promise((resolve) => setTimeout(resolve, 2));
	await followUp();
	await store((held, ctx) => held.delivered({ channel, root: 1, n: 2 }, ctx));
	const { since } = (await cards())[0]!;
	assert.deepEqual([await tell(since), await tell(since + 1)], [true, false]);
});

it("a follow-up that isn't delivered leaves a run nobody looked at as one, or its place to the next", async () => {
	await begin();
	await running();
	await store((held, ctx) => held.stand({ session: SESSION, standing: "failed", reason: "x", told: 0 }, ctx));
	assert.deepEqual([await followUp(), await followUp()], [2, 3]);
	const mark = async () => (await store((held, ctx) => held.runOf({ session: SESSION }, ctx)))?.settledUpTo;
	assert.equal(await mark(), -2);
	const lose = (n: number) => store((held, ctx) => held.notDelivered({ channel, root: 1, n, reason: "no-send" }, ctx));
	await lose(2);
	assert.equal(await mark(), -3);
	await lose(3);
	assert.equal(await mark(), 0);
	await store((held, ctx) => held.takeAsTold({ session: SESSION, answeredUpTo: 5, newest: 8 }, ctx));
	assert.equal(await mark(), 5, "what its session said before is told to nobody");
});
