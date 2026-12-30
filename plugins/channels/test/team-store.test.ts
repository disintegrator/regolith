// What the store keeps of teams beside runs: a thread has one of the two, both share the cap, what an act changed is
// written whole or not at all, and a channel or a session that goes takes its rows and nobody's session along.
// `kindServer`: the store alone, one for the file; a channel for each case. The rules are team-rules.test.ts's.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	type EpochMs,
	type FacetHost,
	method,
	obj,
	openStore,
	type PersonId,
	type PiRoamPrincipal,
	Server,
	type SessionId,
	sqliteBackend,
	str,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { ids, type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { type ChannelId, ChannelKind } from "../contract.ts";
import { channelsPlugin } from "../plugin.ts";
import channelsServer from "../server.ts";
import { actOnTeam, ChannelStore, serveStore, type Told } from "../store.ts";
import { Facts, Messages, Runs } from "../tables.ts";
import * as T from "../team-rules.ts";
import type { ActArgs, TeamActs } from "../team-rows.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const k: KindServer<typeof ChannelKind> = await kindServer(
	{ name: channelsPlugin.name, root, server: channelsServer },
	ChannelKind,
	context,
);
after(() => k.close());
let channel: ChannelId;
beforeEach(async () => {
	channel = await k.thingIn(k.pi, "general");
});

const ANN = { person: "p1" as PersonId, name: "Ann" };
type Store = Awaited<ReturnType<typeof held>>;
const held = () => k.host.get(ChannelStore, {}, context);
const store = async <T>(run: (its: Store) => Promise<T>): Promise<T> => run(await held());
const message = (thread: number, text = "go") => ({
	channel,
	root: thread,
	author: { kind: "person", ...ANN } as const,
	kind: "said" as const,
	parts: [text],
	audience: "everyone" as const,
	answer: null,
});
const single = (thread = 0, cap = 5) =>
	store((its) =>
		its.begin(
			{ message: message(thread), beginning: { handle: "h", handleName: "builder", startedBy: ANN, cap } },
			context,
		),
	);
const seat = (name: string) => ({
	seat: name,
	role: name === T.FACILITATOR ? name : "member",
	handle: name,
	handleName: name,
	instructions: `You are ${name}.`,
	briefVersion: 0,
	model: { provider: "p", model: "m", thinking: "off" },
});
const team = (thread = 0, cap = 5, names = [T.FACILITATOR, "a", "b"]) =>
	store((its) =>
		its.beginTeam(
			{
				message: message(thread),
				beginning: {
					project: k.pi,
					startedBy: ANN,
					deadline: 0 as EpochMs,
					boot: "now",
					seats: names.map(seat),
					cap,
				},
			},
			context,
		),
	);
const whyNot = (begun: object) => ("why" in begun ? begun.why : "begun");
const act = <A extends keyof TeamActs>(name: A, args: ActArgs<A>, thread = 1) =>
	store((its) => actOnTeam(its, { channel, root: thread }, name, args, context));
const record = (thread = 1) => store((its) => its.team({ channel, root: thread }, context)) as Promise<T.Team | null>;
const messagesOf = (thread: number) =>
	store(async (its) => (await its.replies.of.page({ channel, root: thread }, 100, context)).items);
let sessions = 0;
/** A team in thread 1 whose seats all have a session, and its facilitator's and A's. */
const ready = async () => {
	await team();
	const its: Record<string, SessionId> = {};
	for (const name of [T.FACILITATOR, "a", "b"]) {
		its[name] = ids.session(`01900000-0000-7000-8000-${String(++sessions).padStart(12, "0")}`);
		await act("making", [name, null]);
		await act("linked", [name, 1, its[name]!]);
		await act("ready", [name, "1"]);
	}
	return its;
};
const WORLD: T.World = { boot: "now", main: "1", lost: [], away: [] };
const proof = (work: number): T.Proof => ({
	conversation: "1",
	stops: 0,
	heard: [],
	upTo: 0,
	wakes: [{ goal: 1, work, attempt: 1 }],
});
const post = (session: SessionId, entry: number): Told => ({
	author: { kind: "agent", session, handle: "" },
	kind: "answer",
	parts: ["It is so."],
	audience: "details",
	answer: { session, conversation: "1" as never, entry },
});

describe("a thread", () => {
	it("has a run or a team, whichever of the two at once is first, and the other leaves nothing", async () => {
		for (let round = 0; round < 6; round++) {
			const thread = await store((its) => its.add(message(0), context));
			const both = round % 2 === 0 ? [single(thread, 99), team(thread, 99)] : [team(thread, 99), single(thread, 99)];
			const got = (await Promise.all(both)).map(whyNot);
			assert.deepEqual(got, round % 2 === 0 ? ["begun", "has-run"] : ["begun", "has-team"]);
			assert.equal((await messagesOf(thread)).length, 1);
			assert.equal((await record(thread)) === null, round % 2 === 0);
		}
	});

	it("whose run could not start, or is gone, or whose team is over, still has that one", async () => {
		await single();
		await store((its) => its.couldNotStart({ channel, root: 1, reason: "refused" }, context));
		assert.equal(whyNot(await team(1)), "has-run");
		const other = await store((its) => its.add(message(0), context));
		await team(other);
		await act("cancel", [ANN], other);
		assert.deepEqual([whyNot(await single(other)), whyNot(await team(other))], ["has-team", "has-team"]);
	});

	it("with a team takes talk as ever, and no follow-up of a run's", async () => {
		await team();
		assert.equal(await store((its) => its.add(message(1), context)), 2);
		assert.equal(await store((its) => its.followUp(message(1), context)), "gone");
		assert.equal((await messagesOf(1)).length, 1);
	});
});

describe("the cap", () => {
	it("counts every seat of a team that isn't over, from before its seats are made and while it is paused", async () => {
		assert.equal(whyNot(await team(0, 5)), "begun");
		await act("pause", [ANN]);
		assert.equal(whyNot(await team(0, 5)), "full", "three more don't fit in two");
		assert.deepEqual([whyNot(await single(0, 5)), whyNot(await single(0, 5))], ["begun", "begun"]);
		assert.equal(whyNot(await single(0, 5)), "full");
		await act("retire", ["a", ANN, true]);
		assert.equal(whyNot(await single(0, 5)), "full", "another one takes its place");
		await act("retire", ["b", ANN, false]);
		assert.equal(whyNot(await single(0, 5)), "begun");
		await act("cancel", [ANN]);
		assert.equal(whyNot(await team(0, 5, [T.FACILITATOR, "a"])), "begun");
	});

	it("gives the last places to a run or a team, whichever is first, and holds for a run that begins again", async () => {
		for (const first of ["single", "team"]) {
			channel = await k.thingIn(k.pi, first);
			await single(0, 9);
			await single(0, 9);
			const both = first === "single" ? [single(0, 5), team(0, 5)] : [team(0, 5), single(0, 5)];
			assert.deepEqual((await Promise.all(both)).map(whyNot), ["begun", "full"]);
		}
		await store((its) => its.couldNotStart({ channel, root: 1, reason: "refused" }, context));
		const again = (cap: number) => store((its) => its.beginAgain({ channel, root: 1, cap }, context));
		assert.deepEqual([await again(4), await again(5)], ["full", "begun"]);
	});
});

describe("what is written of a team", () => {
	it("is all that an act changed; its answer comes with the outcome and what is missing, once", async () => {
		const its = await ready();
		const chair = its[T.FACILITATOR]!;
		await act("go", ["The goal."]);
		const claimed = await act("bySeat", [chair, proof(1), WORLD, "claim", null]);
		assert.equal((claimed as T.Brief).brief, "The goal.");
		const steps = [
			{ seat: "a", purpose: "Contrast", brief: "Secret.", check: "contrast", required: true, writes: false },
		];
		await act("bySeat", [chair, proof(1), WORLD, "assign", { steps, next: null }]);
		await act("bySeat", [its["a"]!, proof(2), WORLD, "claim", null]);
		await act("bySeat", [its["a"]!, proof(2), WORLD, "block", { work: 2, attempt: 1, why: "No device" }]);
		const { works, texts, wakes, team: row } = (await record())!;
		assert.deepEqual(
			works.map(({ seat: name, state, purpose }) => [name, state, purpose]),
			[
				[T.FACILITATOR, "claimed", ""],
				["a", "blocked", "Contrast"],
				[T.FACILITATOR, "queued", ""],
			],
		);
		assert.deepEqual([texts.map(({ brief }) => brief)[1], wakes.length, row.assigned], ["Secret.", 1, 1]);
		assert.ok(!JSON.stringify([works, wakes, row]).includes("Secret"), "briefs are apart from what may be shown");
		await act("bySeat", [chair, proof(3), WORLD, "claim", null]);
		await act("bySeat", [chair, proof(3), WORLD, "finish", { first: 9, outcome: "partial" }]);
		const end = { first: 9, text: "It is so.", whole: true, post: post(chair, 12) };
		for (let again = 0; again < 2; again++) {
			const done = await act("bySeat", [chair, proof(3), WORLD, "answered", end]);
			assert.equal((done as { state: string }).state, "posted");
		}
		const [answer, ...more] = await messagesOf(1);
		assert.deepEqual([answer?.kind, answer?.parts, more], ["answer", ["It is so."], []]);
		assert.deepEqual([(await record())!.team.outcome, (await record())!.team.answer], ["partial", answer!.n]);
		assert.deepEqual(await store((held) => held.missingOf({ channel, n: answer!.n }, context)), [
			{ check: "contrast", why: "blocked", seat: "a" },
		]);
	});

	it("is nothing when an answer can't be posted, and nothing of a team that isn't there", async () => {
		const its = await ready();
		const chair = its[T.FACILITATOR]!;
		await act("go", ["The goal."]);
		await act("bySeat", [chair, proof(1), WORLD, "claim", null]);
		await act("bySeat", [chair, proof(1), WORLD, "finish", { first: 9, outcome: "complete" }]);
		const before = await record();
		// The rules have it posted by then: what it is posted as is broken.
		await assert.rejects(act("bySeat", [chair, proof(1), WORLD, "answered", { first: 9, text: "x", whole: true }]));
		assert.deepEqual({ ...(await record()), now: 0 }, { ...before, now: 0 });
		assert.equal((await messagesOf(1)).length, 0);
		assert.equal(await act("cancel", [ANN], 99), null);
	});

	it("is nothing of a result that can't be kept, nor the next step it would have released", async () => {
		const its = await ready();
		const chair = its[T.FACILITATOR]!;
		await act("go", ["The goal."]);
		await act("bySeat", [chair, proof(1), WORLD, "claim", null]);
		const steps = [{ seat: "a", purpose: "Look", brief: "Look.", check: "", required: false, writes: false }];
		await act("bySeat", [chair, proof(1), WORLD, "assign", { steps, next: null }]);
		await act("bySeat", [its["a"]!, proof(2), WORLD, "claim", null]);
		const before = await record();
		const submit = (result: unknown) =>
			act("bySeat", [its["a"]!, proof(2), WORLD, "submit", { work: 2, attempt: 1, result: result as string }]);
		// Not text: its row can't be written, when the others were.
		await assert.rejects(submit({ length: 1 }));
		assert.deepEqual({ ...(await record()), now: 0 }, { ...before, now: 0 });
		await submit("Fine.");
		assert.deepEqual(
			(await record())!.works.map(({ state }) => state),
			["claimed", "submitted", "queued"],
		);
	});
});

describe("a message to a team", () => {
	const chaired = async () => {
		const its = await ready();
		const chair = its[T.FACILITATOR]!;
		await act("go", ["The goal."]);
		await act("bySeat", [chair, proof(1), WORLD, "claim", null]);
		return chair;
	};
	const ask = (session: SessionId, options: readonly string[] = ["Left", "Right"]) => {
		const its = { text: "Which?", recommendation: "", options, post: { ...post(session, 0), kind: "said" as const } };
		return act("bySeat", [session, proof(1), WORLD, "ask", its]) as Promise<{ id: number; n: number }>;
	};
	const tell = (who: string, answers: T.Answers | null = null, more: object = {}, goal = 1) =>
		store((its) => {
			const author = { kind: "person", person: who as PersonId, name: who } as const;
			return its.tellTeam({ message: { ...message(1, `By ${who}`), author, ...more }, goal, answers }, context);
		});

	it("is stored with its team told, or not at all; and once, however often it is sent", async () => {
		assert.deepEqual(await tell("ann"), { kind: "not", why: "no-team", who: "" });
		await chaired();
		const request = { requestId: "r", payload: "x" };
		const both = await Promise.all([tell("ann", null, { request }), tell("ann", null, { request })]);
		assert.deepEqual(both, [
			{ kind: "told", n: 2 },
			{ kind: "sent", n: 2 },
		]);
		assert.deepEqual(await tell("ann", null, {}, 2), { kind: "not", why: "over", who: "" });
		const { said, team: row, works } = (await record())!;
		assert.deepEqual([said.map(({ n, by, text }) => [n, by.name, text]), row.input], [[[2, "ann", "By ann"]], 2]);
		assert.equal(works.length, 2);
		assert.equal((await messagesOf(1)).length, 1);
	});

	it("that answers a question counts if it is the first, of two at once too; the other one isn't stored", async () => {
		const chair = await chaired();
		assert.deepEqual(await ask(chair), { id: 1, n: 2 });
		const answers = await Promise.all([tell("ann", { id: 1, option: "1" }), tell("ben", { id: 1, option: "" })]);
		assert.deepEqual(answers, [
			{ kind: "told", n: 3 },
			{ kind: "not", why: "answered", who: "ann" },
		]);
		assert.equal((await messagesOf(1)).length, 2, "the question, and one answer");
		const asked = await store((its) => its.questions.of.page({ channel, root: 1 }, 10, context));
		assert.deepEqual(
			asked.items.map(({ n, state, answeredBy, option, answer }) => [n, state, answeredBy?.name, option, answer]),
			[[2, "answered", "ann", "1", 3]],
		);
		assert.equal((await record())!.wakes.length, 1, "one wake for it");
	});

	it("is no question where that can't be posted, and an open one stays on the card until it is answered", async () => {
		const chair = await chaired();
		const its = { text: "Which?", recommendation: "", options: [] };
		await assert.rejects(act("bySeat", [chair, proof(1), WORLD, "ask", its]));
		assert.deepEqual([(await record())!.questions, (await messagesOf(1)).length], [[], 0]);
		await ask(chair);
		const card = async () => (await store((held) => held.teams.one.page({ channel, root: 1 }, 1, context))).items[0]!;
		assert.deepEqual(
			(await card()).attention.map(({ about, text }) => [about, text]),
			[["question", "Which?"]],
		);
		await tell("ann", { id: 1, option: "" });
		assert.deepEqual((await card()).attention, []);
	});
});

it("a team whose answer wasn't confirmed takes its places again, or stays as it is", async () => {
	const its = await ready();
	const chair = its[T.FACILITATOR]!;
	await act("go", ["The goal."]);
	await act("bySeat", [chair, proof(1), WORLD, "claim", null]);
	await act("bySeat", [chair, proof(1), WORLD, "finish", { first: 9, outcome: "complete" }]);
	await act("unanswered", [chair, 9]);
	assert.equal(whyNot(await single(0, 1)), "begun", "it takes no place meanwhile");
	const mains = Object.fromEntries(Object.values(its).map((session) => [session, "1"]));
	const again = (cap: number) =>
		store((held) =>
			held.reopenTeam({ channel, root: 1, cap, args: [ANN, mains, { boot: "now", lost: [], away: [] }] }, context),
		);
	assert.deepEqual([await again(3), (await record())!.team.outcome], ["full", "unconfirmed"]);
	assert.deepEqual([await again(4), (await record())!.team.outcome], ["", "none"]);
	assert.deepEqual([await again(9), (await messagesOf(1)).length], ["over", 0]);
});

it("a card says that its team isn't compared from the start of a server until it is", async () => {
	await ready();
	const isChecked = async () =>
		(await store((its) => its.teams.one.page({ channel, root: 1 }, 1, context))).items[0]!.rechecked;
	assert.equal(await isChecked(), true);
	await store((its) => its.uncheckTeams(context));
	assert.equal(await isChecked(), false);
	const { seats } = (await record())!;
	const mains = Object.fromEntries(seats.map(({ session }) => [session, "1"]));
	await act("reconciled", [mains, { boot: "later", lost: [], away: [] }]);
	assert.equal(await isChecked(), true);
});

describe("what goes", () => {
	it("with a session is its seat, which says so; the team, its other seats and its thread stay", async () => {
		const its = await ready();
		await act("go", ["The goal."]);
		const listed = () =>
			store(async (held) =>
				(await held.teamOrigins.newest.page({}, 100, context)).items.map(({ session }) => session),
			);
		assert.ok((await listed()).includes(its["a"]!));
		assert.deepEqual(await store((held) => held.forget({ session: its["a"]! }, context)), [channel]);
		const { seats, events } = (await record())!;
		assert.deepEqual(seats.map(({ setup }) => setup).toSorted(), ["gone", "ready", "ready"]);
		assert.deepEqual(
			events.map(({ about, seat: name }) => [about, name]),
			[["seat-gone", "a"]],
		);
		const now = await listed();
		assert.deepEqual([now.includes(its["a"]!), now.includes(its["b"]!)], [false, true]);
	});

	it("with a channel is its team, and no late write brings anything of it back", async () => {
		await team();
		await store((its) => its.clear({ channel }, context));
		assert.equal(await record(), null);
		assert.equal(await act("cancel", [ANN]), null);
		assert.equal(await record(), null);
	});
});

it("a store from before teams opens as it was, and takes teams and sends beside its rows", async () => {
	const folder = await mkdtemp(join(tmpdir(), "channels-"));
	after(() => rm(folder, { recursive: true, force: true }));
	/** A host on that store, with `serve` alone. */
	const on = async <A>(
		serve: (host: FacetHost<PiRoamPrincipal>) => void,
		work: (host: ReturnType<typeof createHost<PiRoamPrincipal>>) => Promise<A>,
	) => {
		const file = await openStore(sqliteBackend(await openNodeSqliteDatabase(join(folder, "store.db"))), context);
		const host = createHost<PiRoamPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			principalKey: callerKey,
			store: file,
			onError: (error) => assert.fail(JSON.stringify(error)),
		});
		try {
			await host.load([{ name: channelsPlugin.name, facet: defineFacet(serve) }], context);
			return await work(host);
		} finally {
			await host.close(context);
			await file.close(context);
		}
	};
	// The store's name, with the tables it had: what a server before this one left.
	const Before = channelsPlugin.local("store", {
		version: 1,
		params: {},
		members: { write: method(obj({ session: str() })) },
	});
	const never = 0 as EpochMs;
	await on(
		(host) =>
			host.serve(Before, (_params, self) => {
				const [all, runs, facts] = [self.table(Messages), self.table(Runs), self.table(Facts)];
				return {
					write: ({ session }, ctx) =>
						self.tx(async (tx) => {
							const { parts, ...said } = message(0, "before");
							tx.put(all, {
								...said,
								parts,
								n: 1,
								at: 5 as EpochMs,
								editedAt: never,
								deletedAt: never,
								replies: 0,
							});
							tx.put(runs, {
								channel,
								root: 1,
								session: session as SessionId,
								handle: "h",
								handleName: "builder",
								startedWith: 1,
								startedBy: ANN,
								startedAt: never,
								standing: "settled",
								reason: "",
								since: never,
								asked: 0,
								posted: 4,
								settledUpTo: 4,
								heardUpTo: 1,
								declared: { running: "", waitingFor: "" },
								offered: [],
							});
							tx.put(facts, {
								session: session as SessionId,
								active: false,
								wakeAt: never,
								open: [],
								at: never,
								incarnation: "",
								told: 1,
							});
							return null;
						}, ctx),
				};
			}),
		async (host) => (await host.get(Before, {}, context)).write({ session: "s1" }, context),
	);
	await on(serveStore, async (host) => {
		const its = await host.get(ChannelStore, {}, context);
		assert.deepEqual(
			(await its.top.of.page({ channel }, 10, context)).items.map(({ n, parts }) => [n, parts]),
			[[1, ["before"]]],
		);
		assert.equal((await its.runs.of.page({ channel }, 10, context)).items[0]?.standing, "settled");
		assert.equal(await its.followUp(message(1), context), 2, "its run goes on");
		assert.deepEqual(
			(await its.origins.newest.page({}, 10, context)).items.map(({ session }) => session),
			["s1"],
		);
		const request = { requestId: "r1", payload: "x" };
		assert.equal(await its.add({ ...message(0), request }, context), 3);
		assert.equal(await its.add({ ...message(0), request }, context), 3);
	});
});
