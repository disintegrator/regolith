// The buttons on answers and what an agent declares: when they come, when they go, and that a press counts once.
// `kindServer`: the store alone, without a session.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type PersonId, type Reference } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ids, type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { type ChannelId, ChannelKind } from "../contract.ts";
import { channelsPlugin } from "../plugin.ts";
import channelsServer from "../server.ts";
import { ChannelStore } from "../store.ts";
import { told } from "../telling.ts";

const ANN = { person: "p1" as PersonId, name: "Ann" };
const SESSION = ids.session("01900000-0000-7000-8000-000000000001");
const OFFER = { label: "Ship it", text: "Ship it now.", handle: "", handleName: "" };
const OTHER = { ...OFFER, label: "Review", handle: "h2", handleName: "reviewer" };

let k: KindServer<typeof ChannelKind>;
let channel: ChannelId;
beforeEach(async () => {
	const root = fileURLToPath(new URL("../", import.meta.url));
	k = await kindServer({ name: channelsPlugin.name, root, server: channelsServer }, ChannelKind, context);
	channel = await k.thingIn(k.pi, "general");
	await begin();
	await store(async (held, ctx) => {
		await held.link({ channel, root: 1, session: SESSION }, ctx);
		await held.delivered({ channel, root: 1, n: 1 }, ctx);
	});
});
afterEach(() => k.close());

type Store = Reference<typeof ChannelStore>;
const store = <T>(run: (held: Store, ctx: Parameters<Store["newest"]>[1]) => Promise<T>): Promise<T> =>
	k.host.root(async (ctx) => run(await ctx.get(ChannelStore, {}), ctx), context);
const message = (root: number, pressed?: string) => ({
	channel,
	root,
	author: { kind: "person", ...ANN } as const,
	kind: "said" as const,
	parts: ["go"],
	audience: "everyone" as const,
	answer: null,
	...(pressed === undefined ? {} : { pressed: { channel, n: 2, id: pressed } }),
});
const begin = (pressed?: string, cap = 5) =>
	store((held, ctx) =>
		held.begin(
			{ message: message(0, pressed), beginning: { handle: "h", handleName: "builder", startedBy: ANN, cap } },
			ctx,
		),
	);
const followUp = (pressed?: string) => store((held, ctx) => held.followUp(message(1, pressed), ctx));
const offer = (...offered: (typeof OFFER)[]) => store((held, ctx) => held.offer({ session: SESSION, offered }, ctx));
const declare = (running: string) =>
	store((held, ctx) => held.declare({ session: SESSION, running, waitingFor: "" }, ctx));
const answer = (entry: number) => ({
	entry,
	post: told(
		{ conversation: "1" as ConversationKey, entry, text: "Done." },
		{ session: SESSION, handle: "builder", form: "link" },
	),
});
/** The session comes to an end, having heard entry `newest`, and answers with it. */
const settles = (newest: number, over: Partial<Parameters<Store["conclude"]>[0]> = {}) =>
	store((held, ctx) =>
		held.conclude(
			{
				session: SESSION,
				standing: "settled",
				reason: "",
				told: 0,
				answeredUpTo: newest,
				newest,
				takenUp: 0,
				posts: newest === 0 ? [] : [answer(newest)],
				...over,
			},
			ctx,
		),
	);
const works = (standing: "working" | "needs-you" = "working") =>
	store((held, ctx) => held.stand({ session: SESSION, standing, reason: "0 0", told: 0 }, ctx));
/** The buttons in the thread: where each is and how it stands. */
const buttons = async () =>
	(await store((held, ctx) => held.actions.of.page({ channel, root: 1 }, 100, ctx))).items
		.map(({ n, id, label, state }) => `${n}.${id} ${label} ${state}`)
		.toSorted();
const declared = async () =>
	(await store((held, ctx) => held.runs.one.page({ channel, root: 1 }, 1, ctx))).items[0]?.declared.running;

describe("buttons", () => {
	it("go to the answer, the newest offer alone", async () => {
		await offer(OTHER);
		await offer(OFFER, OTHER);
		assert.deepEqual(await buttons(), []);
		await settles(5);
		assert.deepEqual(await buttons(), ["2.1 Ship it open", "2.2 Review open"]);
	});

	it("are dropped when the work ends without an answer for the thread, and never land on a later one", async () => {
		await offer(OFFER);
		await settles(5, { posts: [] });
		// Nobody saw it work in between.
		await settles(6);
		await works();
		await settles(7);
		await works();
		await offer(OFFER);
		await settles(9, { standing: "failed", answeredUpTo: 0 });
		await works();
		await settles(11);
		assert.deepEqual(await buttons(), []);
	});

	it("expire once the session works again, by whatever is seen of it first", async () => {
		const again = {
			working: () => works(),
			"a question": () => works("needs-you"),
			"a follow-up": () => followUp(),
			"another offer": () => offer(),
			"an end alone": () => settles(99, { posts: [] }),
			"a failure alone": () => settles(100, { standing: "failed", posts: [], answeredUpTo: 0 }),
			"its removal": () => store((held, ctx) => held.forget({ session: SESSION }, ctx)),
		};
		let entry = 5;
		for (const [what, happens] of Object.entries(again)) {
			await works();
			await offer(OFFER);
			// A follow-up is on its way else, and nothing is written.
			for (const n of [1, 2, 3, 4, 5, 6, 7, 8])
				await store((held, ctx) => held.delivered({ channel, root: 1, n }, ctx));
			await settles(++entry);
			assert.equal((await buttons()).filter((each) => each.endsWith("open")).length, 1, what);
			await happens();
			assert.deepEqual(
				(await buttons()).filter((each) => each.endsWith("open")),
				[],
				what,
			);
		}
	});

	it("stay when an end is only looked at again", async () => {
		await offer(OFFER);
		await declare("The build");
		await settles(5);
		await settles(0);
		assert.deepEqual([await buttons(), await declared()], [["2.1 Ship it open"], "The build"]);
	});
});

describe("a press", () => {
	beforeEach(async () => {
		await offer(OFFER, OTHER);
		await settles(5);
	});

	it("counts once, of two at once, and says who was first", async () => {
		const both = await Promise.all([followUp("1"), followUp("1")]);
		assert.deepEqual(new Set(both), new Set([3, "pressed"]));
		const [button] = (await store((held, ctx) => held.actions.one.page({ channel, n: 2, id: "1" }, 1, ctx))).items;
		assert.deepEqual([button?.state, button?.usedBy], ["used", ANN]);
		const [sent] = (await store((held, ctx) => held.replies.of.page({ channel, root: 1 }, 1, ctx))).items;
		assert.deepEqual([sent?.kind, sent?.pressed], ["said", true]);
	});

	it("starts one thing, of two at once", async () => {
		const both = await Promise.all([begin("2"), begin("2")]);
		assert.deepEqual(both.map(({ kind }) => kind).toSorted(), ["begun", "not"]);
		assert.equal((await store((held, ctx) => held.runs.of.page({ channel }, 10, ctx))).items.length, 2);
	});

	it("that is refused leaves the button open, and stores nothing", async () => {
		await begin();
		assert.deepEqual(await begin("2", 1), { kind: "not", why: "full" });
		assert.deepEqual(await buttons(), ["2.1 Ship it open", "2.2 Review open"]);
	});

	it("of a button that expired or never was does nothing", async () => {
		assert.equal(await followUp("3"), "pressed");
		await works();
		assert.equal(await followUp("1"), "pressed");
		assert.deepEqual(await begin("2"), { kind: "not", why: "pressed" });
	});
});

describe("what is declared", () => {
	it("stays through a question and to the end of the work, and goes when the session works again", async () => {
		await declare("The build");
		await works("needs-you");
		await works();
		await settles(5);
		assert.equal(await declared(), "The build");
		await works();
		assert.equal(await declared(), "");
	});

	it("goes when nobody saw the session work again, unless it was declared then", async () => {
		await declare("The build");
		await settles(5);
		await settles(7);
		assert.equal(await declared(), "");
		await declare("The tests");
		await settles(9);
		assert.equal(await declared(), "The tests");
	});

	it("goes when the work fails or is stopped", async () => {
		await declare("The build");
		await settles(5, { standing: "stopped", posts: [], answeredUpTo: 0 });
		assert.equal(await declared(), "");
	});
});

it("a session without a run offers and declares nothing", async () => {
	const session = ids.session("01900000-0000-7000-8000-000000000002");
	assert.equal(await store((held, ctx) => held.offer({ session, offered: [OFFER] }, ctx)), false);
	assert.equal(await store((held, ctx) => held.declare({ session, running: "x", waitingFor: "" }, ctx)), false);
});
