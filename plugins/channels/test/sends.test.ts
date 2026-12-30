// A post sent twice is one, whichever way it goes: talk, a reply, work that starts, work that goes on, a press. By the
// channel's own contract on Pi's server. And a page from before the update, which sends no ids.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type Ctx,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type PagePerson, person, refused, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { ChannelKind, ChannelKindV1, OFFER, ThreadV1 } from "../contract.ts";
import { payloadOf } from "../sends.ts";
import { ChannelStore } from "../store.ts";
import { type Runs, runs, script } from "./runs.ts";

let r: Runs;
let ann: PagePerson;
let room: Awaited<ReturnType<Runs["room"]>>;
before(async () => {
	r = await runs();
	ann = await person(r.server(), { name: "Ann", in: [r.project] }, context);
});
after(() => r.close());
beforeEach(async () => {
	room = await r.room();
});

let ids = 0;
const newId = () => `id-${++ids}`;
const holding = (ref: Reference<typeof ChannelKind.contract>) => withTicks(ref, "write")!;
const writes = <T>(
	who: PiRoamPrincipal,
	run: (held: ReturnType<typeof holding>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
) => r.as(who, async (ctx) => run(holding(await r.held(ctx, room.channel)), ctx));
const post = (
	parts: readonly SendPart[],
	requestId?: string,
	{ root = 0, who = ann as PiRoamPrincipal } = {},
): Promise<number> =>
	writes(who, (held, ctx) =>
		held.post(
			{ root, parts: [...parts], audience: "everyone", ...(requestId === undefined ? {} : { requestId }) },
			ctx,
		),
	);
const press = (n: number, requestId?: string): Promise<{ root: number; n: number }> =>
	writes(ann, (held, ctx) => held.press({ n, action: "1", ...(requestId === undefined ? {} : { requestId }) }, ctx));
const lookup = (requestId: string, who: PiRoamPrincipal = ann): Promise<number | null> =>
	writes(who, (held, ctx) => held.lookup({ requestId }, ctx));
/** Every message of the channel by its number, and how many runs there are. */
const stored = () =>
	r.asServer(async (ctx) => {
		const store = await ctx.get(ChannelStore, {});
		const { channel } = room;
		const top = (await store.top.of.page({ channel }, 100, ctx)).items;
		const under = await Promise.all(
			top.map(async ({ n }) => (await store.replies.of.page({ channel, root: n }, 100, ctx)).items),
		);
		return {
			said: [...top, ...under.flat()].filter(({ kind }) => kind === "said").length,
			runs: (await store.runs.of.page({ channel }, 100, ctx)).items.length,
		};
	});

describe("the same post again", () => {
	it("is the one there is, at the top and in a thread, also two at once; under another's id it is their own", async () => {
		const [one, two] = [newId(), newId()];
		const n = await post(["Hi"], one);
		assert.equal(await post(["Hi"], one), n);
		assert.deepEqual(
			new Set(await Promise.all([1, 2, 3].map(() => post(["Yes"], two, { root: n })))),
			new Set([n + 1]),
		);
		assert.deepEqual(await stored(), { said: 2, runs: 0 });
		assert.equal(await post(["Hi"], one, { who: r.by }), n + 2);
		assert.deepEqual([await lookup(one), await lookup(one, r.by)], [n, n + 2]);
	});

	it("starts one session, goes on once and presses once, whatever has changed since", async () => {
		const offer = script(
			`return await tools.${OFFER}(${JSON.stringify({ buttons: [{ label: "Ship", text: "Ship it." }] })})`,
		);
		const builder = await r.handle("builder", [offer, "Done.", "Again.", "Shipped."]);
		const [start, on, ship] = [newId(), newId(), newId()];
		const go = [r.at(builder), " go"];
		const [n, same] = await Promise.all([post(go, start), post(go, start)]);
		assert.equal(n, same);
		await room.standing(n!, "settled");
		const [answer] = await room.replies(n!, (rows) => rows.length === 1, "the answer");
		const pressed = await press(answer!.n, ship);
		// Its button is used by now, and it is no second press.
		assert.deepEqual(await press(answer!.n, ship), pressed);
		await refused(press(answer!.n, newId()), "invalid", "alreadyPressed");
		await room.replies(n!, (rows) => rows.filter(({ kind }) => kind === "answer").length === 2, "the next answer");
		await room.standing(n!, "settled");
		const more = [r.at(builder), " and more"];
		const [first, second] = await Promise.all([post(more, on, { root: n! }), post(more, on, { root: n! })]);
		assert.equal(first, second);
		// A first outcome stands although its author couldn't do it now.
		const things = await thingsStore(r.server().host, context);
		await things.remove({ workspace: r.project, thing: builder }, context);
		assert.equal(await post(go, start), n);
		assert.deepEqual(await stored(), { said: 3, runs: 1 });
	});
});

it("two that were both new when they were looked at are one where they are stored", async () => {
	const startedBy = { person: ann.person, name: ann.name };
	const message = (root: number, requestId: string) => ({
		channel: room.channel,
		root,
		author: { kind: "person" as const, ...startedBy },
		kind: "said" as const,
		parts: ["go"],
		audience: "everyone" as const,
		answer: null,
		request: { requestId, payload: "x" },
	});
	const beginning = { handle: "h", handleName: "h", startedBy, cap: 1 };
	await r.asServer(async (ctx) => {
		const store = await ctx.get(ChannelStore, {});
		const begin = () => store.begin({ message: message(0, "start"), beginning }, ctx);
		// The one run fills the channel: the same again isn't refused for that.
		assert.deepEqual(await Promise.all([begin(), begin()]), [
			{ kind: "begun", n: 1 },
			{ kind: "sent", n: 1 },
		]);
		await store.link({ channel: room.channel, root: 1, session: "s" as SessionId }, ctx);
		const on = () => store.followUp(message(1, "on"), ctx);
		assert.deepEqual(await Promise.all([on(), on()]), [2, 2]);
	});
	assert.deepEqual(await stored(), { said: 2, runs: 1 });
});

describe("an id", () => {
	it("of another post is refused, and nothing is stored; a refused post's may be used again", async () => {
		const id = newId();
		const n = await post(["Hi"], id);
		await refused(post(["Ho"], id), "invalid", "sentOther");
		await refused(post(["Hi"], id, { root: n }), "invalid", "sentOther");
		const other = newId();
		await refused(post([" "], other), "invalid", "nothingWritten");
		assert.equal(await post(["Words"], other), n + 1);
		assert.deepEqual(await stored(), { said: 2, runs: 0 });
	});

	it("looked up before its post came is never one's: whichever comes first, both are told the same", async () => {
		const never = newId();
		assert.equal(await lookup(never), null);
		await refused(post(["Late"], never), "invalid", "sentTooLate");
		assert.equal(await lookup(never), null);
		for (let round = 0; round < 6; round++) {
			const id = newId();
			const send = () => post([`Round ${round}`], id).catch(() => null);
			const [one, two] = await Promise.all(round % 2 === 0 ? [send(), lookup(id)] : [lookup(id), send()]);
			assert.equal(one, two);
		}
	});

	it("is known by all that was sent, whichever way round its fields came", () => {
		const part = { kind: "mention", type: "a", subject: { x: 1, y: [1, 2] }, label: "l" };
		const turned = { label: "l", subject: { y: [1, 2], x: 1 }, type: "a", kind: "mention" };
		assert.equal(payloadOf(["post", 0, [part]]), payloadOf(["post", 0, [turned]]));
		assert.notEqual(
			payloadOf(["post", 0, [part]]),
			payloadOf(["post", 0, [{ ...part, subject: { x: 1, y: [2, 1] } }]]),
		);
	});
});

it("a page from before the update posts, presses and reads as it did", async () => {
	const at = { workspace: r.project, thing: room.channel };
	await r.as(ann, async (ctx) => {
		const held = withTicks(await ctx.get(ChannelKindV1.contract, at), "write")!;
		const hi = { root: 0, parts: ["Hi"], audience: "everyone" as const };
		assert.deepEqual([await held.post(hi, ctx), await held.post(hi, ctx)], [1, 2], "each is a post of its own");
		await refused(held.press({ n: 1, action: "1" }, ctx), "invalid", "buttonExpired");
		await until(held.messages, ({ rows }) => rows.length === 2, within("its messages", ctx));
	});
	await r.as(ann, async (ctx) => {
		const thread = await ctx.get(ThreadV1, {
			workspace: r.project,
			channel: room.channel,
			root: 1,
			screen: "old",
		});
		await until(thread.first, (first) => first?.n === 1, within("its thread", ctx));
	});
	assert.equal(await post(["Hi"]), 3, "as is one without an id from a new page");
});
