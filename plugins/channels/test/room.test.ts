// A channel on the server: what is said in it and in its threads, who may read and post, and what its row tells the
// lists. `kindServer`: rights and stored rows, without a page.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type Ctx,
	MyMarks,
	type PiRoamPrincipal,
	type Reference,
	SelectionList,
	until,
	withTicks,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { ids, type KindServer, kindServer, type PagePerson, refused, within } from "@earendil-works/pi-roam/v1/testing";
import {
	type ChannelId,
	ChannelKind,
	ChannelsBelow,
	type ChannelSummary,
	MESSAGE_BYTES_MAX,
	PAGE,
	ReadUpTo,
	Thread,
} from "../contract.ts";
import { channelsPlugin } from "../plugin.ts";
import type { Post } from "../posting.ts";
import channelsServer from "../server.ts";
import { ChannelStore } from "../store.ts";

const SESSION = ids.session("01900000-0000-7000-8000-000000000001");
const AGENTS = { kind: "worker", session: SESSION } as const;

let k: KindServer<typeof ChannelKind>;
let channel: ChannelId;
/** A session's place, below the channel's. */
let session: WorkspaceId;
let ann: PagePerson;
let ben: PagePerson;
beforeEach(async () => {
	const root = fileURLToPath(new URL("../", import.meta.url));
	k = await kindServer({ name: channelsPlugin.name, root, server: channelsServer }, ChannelKind, context);
	channel = await k.thingIn(k.pi, "general");
	session = await k.workspace(SESSION);
	ann = await k.person("Ann");
	ben = await k.person("Ben");
});
afterEach(() => k.close());

const as = <T>(who: PiRoamPrincipal, run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> =>
	k.host.root(run, context, { principal: who });
const post = (
	who: PiRoamPrincipal,
	words: string | (Partial<Omit<Post, "parts">> & { parts: SendPart[] }),
	from: WorkspaceId = k.pi,
): Promise<number> =>
	k.holding(who, from, channel, (ref, ctx) =>
		withTicks(ref, "write")!.post(
			{ root: 0, audience: "everyone", ...(typeof words === "string" ? { parts: [words] } : words) },
			ctx,
		),
	);
const said = ({ parts }: { readonly parts: readonly unknown[] }) => parts.join("");
/** The top level as `ann` first sees it, newest first. */
const top = () =>
	k.holding(
		ann,
		k.pi,
		channel,
		async (ref, ctx) => (await until(ref.messages!, () => true, within("the list", ctx))).rows,
	);
const inThread = <T>(
	root: number,
	run: (thread: Reference<typeof Thread>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	who: PiRoamPrincipal = ann,
	workspace: WorkspaceId = k.pi,
) => as(who, async (ctx) => run(await ctx.get(Thread, { workspace, channel, root, screen: "s1" }), ctx));
const replies = (root: number) =>
	inThread(root, async (thread, ctx) => ({
		first: await until(thread.first, () => true, within("the first message", ctx)),
		rows: (await until(thread.replies, () => true, within("the replies", ctx))).rows,
	}));
/** The channel's row as `who`'s sidebar has it. */
const row = (who: PagePerson, done: (summary: ChannelSummary, mark: number) => boolean = () => true) =>
	as(who, async (ctx) => {
		const list = await ctx.get(SelectionList, { screen: "s1", selection: ChannelsBelow.name, workspace: k.pi });
		const read = (rows: (typeof list.list.value)["rows"]) => {
			const summary = (rows[0]?.summary ?? { newest: 0, needsYou: 0 }) as ChannelSummary;
			return { ...summary, mark: Number(rows[0]?.marks[ReadUpTo.name] ?? 0) };
		};
		const now = await until(
			list.list,
			({ rows }) => {
				const { mark, ...summary } = read(rows);
				return done(summary, mark);
			},
			within("the row", ctx),
		);
		return read(now.rows);
	});

describe("what is said", () => {
	it("is numbered through the channel, the top level newest first with each thread's replies counted", async () => {
		assert.equal(await post(ann, "One"), 1);
		assert.equal(await post(ben, "Two"), 2);
		assert.equal(await post(ben, { root: 1, parts: ["Re one"] }), 3);
		assert.equal(await post(ann, { root: 1, parts: ["Re one again"] }), 4);
		assert.deepEqual(
			(await top()).map((message) => [message.n, said(message), message.replies]),
			[
				[2, "Two", 0],
				[1, "One", 2],
			],
		);
	});

	it("is in its thread in the order it was said, newest first, beside the thread's first message", async () => {
		await post(ann, "One");
		await post(ann, "Two");
		for (const [root, words] of [
			[1, "a"],
			[2, "elsewhere"],
			[1, "b"],
			[1, "c"],
		] as const)
			await post(ben, { root, parts: [words] });
		const thread = await replies(1);
		assert.deepEqual([thread.first?.n, thread.first?.replies], [1, 3]);
		assert.deepEqual(thread.rows.map(said), ["c", "b", "a"]);
	});

	it("comes a page at a time, or through the message asked for", async () => {
		const all = PAGE * 3 + 5;
		await post(ann, "One");
		for (let n = 2; n <= all; n++) await post(ann, `${n}`);
		await k.holding(ann, k.pi, channel, async (ref, ctx) => {
			const watched = await ref.messages!.watch(ctx);
			const oldest = () => ref.messages!.value.rows.at(-1)?.n;
			assert.equal(oldest(), all - PAGE + 1);
			await ref.more!({}, ctx);
			assert.equal(oldest(), all - 2 * PAGE + 1);
			await ref.more!({ to: all - PAGE }, ctx);
			assert.equal(oldest(), all - 2 * PAGE + 1, "loaded already");
			await ref.more!({ to: 3 }, ctx);
			assert.equal(oldest(), 1);
			assert.equal(ref.messages!.value.moreAfter, false);
			await watched.stop();
		});
	});

	it("in a thread comes a page at a time too", async () => {
		await post(ann, "One");
		for (let n = 0; n < PAGE + 1; n++) await post(ann, { root: 1, parts: [`${n}`] });
		await inThread(1, async (thread, ctx) => {
			const watched = await thread.replies.watch(ctx);
			assert.equal(thread.replies.value.rows.length, PAGE);
			await thread.more({}, ctx);
			assert.equal(thread.replies.value.rows.length, PAGE + 1);
			await watched.stop();
		});
	});

	it("keeps its author's name as it was, and never one the call says", async () => {
		await post(ann, "One");
		await post(AGENTS, "Two", session);
		const [second, first] = await top();
		assert.deepEqual(first?.author, { kind: "person", person: ann.person, name: "Ann" });
		assert.deepEqual(second?.author, { kind: "agent", session: SESSION, handle: "" });
	});
});

describe("a refused message", () => {
	const nothing = async () => assert.deepEqual(await top(), []);

	it("of no words", async () => {
		await refused(post(ann, { parts: [] }), "invalid", "nothingWritten");
		await refused(post(ann, { parts: [" ", "\n"] }), "invalid", "nothingWritten");
		await nothing();
	});

	it("too large for a list to carry", async () => {
		await refused(post(ann, "字".repeat(MESSAGE_BYTES_MAX / 3)), "invalid", "tooLong");
		await nothing();
	});

	it("to a thread that isn't there, or hangs on a reply", async () => {
		await refused(post(ann, { root: 1, parts: ["Hi"] }), "invalid", "threadGone");
		await nothing();
		await post(ann, "One");
		await post(ann, { root: 1, parts: ["Re"] });
		await refused(post(ann, { root: 2, parts: ["Re re"] }), "invalid", "threadGone");
		for (const root of [2, 7]) assert.deepEqual(await replies(root), { first: null, rows: [] });
	});

	it("of the server's own code: only people and agents say something", async () => {
		await refused(post({ kind: "server" }, "Hi"), "forbidden", "notYours");
		await nothing();
	});
});

describe("whom a message is for", () => {
	it("is everyone for a person's, and what an agent says for its own", async () => {
		await post(ann, { parts: ["One"], audience: "agents" });
		await post(AGENTS, { parts: ["Two"], audience: "agents" }, session);
		assert.deepEqual(
			(await top()).map(({ audience }) => audience),
			["agents", "everyone"],
		);
	});
});

describe("the channel's row", () => {
	it("names the newest message, but none for agents alone", async () => {
		await post(AGENTS, { parts: ["Psst"], audience: "agents" }, session);
		assert.equal((await row(ben)).newest, 0);
		await post(ann, "One");
		await post(ann, { root: 2, parts: ["Re"] });
		await post(AGENTS, { parts: ["Psst"], audience: "agents" }, session);
		assert.deepEqual(await row(ben), { newest: 3, needsYou: 0, mark: 0 });
		await post(AGENTS, { parts: ["In short.\n\nAt length."], audience: "details" }, session);
		assert.equal((await row(ben)).newest, 5);
	});

	it("is never ahead of the author's own mark, which no one else gets", async () => {
		const seen: [newest: number, mark: number][] = [];
		await as(ann, async (ctx) => {
			const list = await ctx.get(SelectionList, { screen: "s2", selection: ChannelsBelow.name, workspace: k.pi });
			const watched = await list.list.watch(ctx);
			watched.start(async (call) => {
				if (call.kind !== "value") return;
				const [now] = call.value.rows;
				seen.push([Number(now?.summary?.["newest"] ?? 0), Number(now?.marks[ReadUpTo.name] ?? 0)]);
			});
			for (const words of ["One", "Two", "Three"]) await post(ann, words);
			await until(list.list, ({ rows }) => rows[0]?.summary?.["newest"] === 3, within("the third", ctx));
			await watched.stop();
		});
		assert.ok(seen.length > 0);
		for (const [newest, mark] of seen) assert.ok(newest <= mark, JSON.stringify(seen));
		assert.deepEqual(await row(ann), { newest: 3, needsYou: 0, mark: 3 });
		assert.equal((await row(ben)).mark, 0);
	});

	it("is told of a post marked out of its turn too, and nothing is reported", async (t) => {
		const reported = t.mock.method(console, "error");
		await post(ann, "One");
		await as(ann, async (ctx) => {
			const marks = await ctx.get(MyMarks, {});
			await marks.set({ workspace: k.pi, row: channel, mark: ReadUpTo.name, value: 9 }, ctx);
		});
		assert.equal(await post(ann, "Two"), 2);
		assert.deepEqual(await row(ann), { newest: 2, needsYou: 0, mark: 9 });
		assert.equal(reported.mock.callCount(), 0);
	});

	it("is made right as the plugin starts, for a post nobody was told of", async () => {
		await post(ann, "One");
		await k.things.setFacts(
			{ kind: ChannelKind.name, row: channel, touchedAt: ids.epochMs(1), summary: { newest: 0, needsYou: 2 } },
			context,
		);
		assert.equal((await row(ben)).newest, 0);
		await k.reload();
		assert.deepEqual(await row(ben, ({ newest }) => newest === 1), { newest: 1, needsYou: 0, mark: 0 });
	});
});

describe("who may", () => {
	const READ = ["history", "holdTeam", "messages", "more", "read", "runs", "settings", "teams"];
	const WRITE = [...READ, "answer", "goOnTeam", "lookup", "post", "press", "tryAgain", "write"].toSorted();
	const person = (who: PagePerson) => ({ kind: "person", person: who.person }) as const;

	it("read and post, by their role", async () => {
		await k.role(k.pi, k.pi, person(ben), "viewer");
		assert.deepEqual(await k.granted(ben, k.pi, channel), READ);
		await k.role(k.pi, k.pi, person(ben), "participant");
		assert.deepEqual(await k.granted(ben, k.pi, channel), WRITE);
		assert.deepEqual(await k.granted(ann, k.pi, channel), ["configure", "manage", ...WRITE].toSorted());
	});

	it("reach it from a place below: a guest there and its agents read and post, a Viewer there reads", async () => {
		const guest = await k.person("Guest", session);
		const looker = await k.person("Looker", session);
		await k.role(session, session, person(guest), "participant");
		await k.role(session, session, person(looker), "viewer");
		assert.deepEqual(await k.granted(guest, session, channel), WRITE);
		assert.deepEqual(await k.granted(AGENTS, session, channel), WRITE);
		assert.deepEqual(await k.granted(looker, session, channel), READ);
		await refused(k.granted(guest, k.pi, channel), "forbidden");
		assert.equal(await post(guest, "Hi", session), 1);
		assert.equal((await inThread(1, async (thread) => thread.first.value, looker, session))?.n, 1);
		await refused(
			inThread(1, async (thread) => thread.first.value, guest),
			"forbidden",
			"noAccess",
		);
	});

	it("open it by a role on the channel alone", async () => {
		const friend = await k.person("Friend", session);
		await k.role(session, session, person(friend), undefined);
		await refused(k.granted(friend, k.pi, channel), "forbidden");
		await k.role(k.pi, channel, person(friend), "participant");
		assert.deepEqual(await k.granted(friend, k.pi, channel), WRITE);
	});

	it("no longer read an open thread once Read is taken away", async () => {
		await post(ann, "One");
		await inThread(
			1,
			async (thread, ctx) => {
				await until(thread.first, (first) => first !== null, within("the thread", ctx));
				await k.role(k.pi, channel, person(ben), "none");
				await until(
					thread.state,
					(state) => state.kind === "failed" && state.cause.kind === "denied",
					within("Ben denied", ctx),
				);
			},
			ben,
		);
	});
});

it("a deleted channel leaves no message behind", async () => {
	const spoken = () => k.host.root(async (ctx) => (await ctx.get(ChannelStore, {})).spoken({}, ctx), context);
	const other = await k.thingIn(k.pi, "random");
	await post(ann, "One");
	await k.holding(ann, k.pi, other, (ref, ctx) => ref.post!({ root: 0, parts: ["Hi"], audience: "everyone" }, ctx));
	assert.deepEqual(new Set(await spoken()), new Set([channel, other]));
	await k.things.remove({ workspace: k.pi, thing: channel }, context);
	// The clearing follows the removal: nothing tells when it is done.
	const limit = Date.now() + 10_000;
	while ((await spoken()).length > 1 && Date.now() < limit) await setImmediate();
	assert.deepEqual(await spoken(), [other]);
});
