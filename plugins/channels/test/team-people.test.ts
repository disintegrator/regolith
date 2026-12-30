// What people do in a team's thread through the channel itself, on Pi's real server: writing to the team or to people
// alone, answering its question, and what a reader is told of it. No worker starts: the test does the seats' part. What
// counts first and is stored once is team-store.test.ts's.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	epochNow,
	type PiRoamPrincipal,
	type Reference,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { type PagePerson, refused, within } from "@earendil-works/pi-roam/v1/testing";
import { type ChannelId, type HandleId, Thread, type To } from "../contract.ts";
import { FACILITATOR_BRIEF } from "../facilitator-brief.ts";
import { FACILITATOR, type Lost, type Team } from "../team-rules.ts";
import { goOnTeam } from "../team-steering.ts";
import { openAgain, startTeam } from "../team-starting.ts";
import { proof, teams } from "./teams.ts";

const t = await teams({ asleep: true });
after(() => t.close());
let [builder, reviewer, tester] = ["", "", ""] as HandleId[] as [HandleId, HandleId, HandleId];
let channel: ChannelId;
let root: number;
before(async () => {
	await t.facilitator([]);
	builder = await t.handle("builder", [], "SECRET instructions");
	reviewer = await t.handle("reviewer", [], "SECRET instructions");
	tester = await t.handle("tester", []);
});
beforeEach(async () => {
	channel = await t.makeChannel("teams", t.project);
	const parts = [t.at(builder), " ", t.at(reviewer, "reviewer"), " fix it"];
	root = await t.called(channel, t.sam, startTeam(t.sam, { root: 0, parts }));
	await t.desk(await chair(), (desk, ctx) => desk.claim(proof([1]), ctx));
});
const team = () => t.teamOf(channel, root) as Promise<Team>;
const sessionOf = async (name: string) => (await team()).seats.find(({ seat }) => seat === name)!.session;
const chair = () => sessionOf(FACILITATOR);
const TEAM: To = { kind: "team", goal: 1 };
const post = (
	parts: readonly SendPart[],
	more: { to?: To; answers?: number; requestId?: string } = {},
	who: PiRoamPrincipal = t.sam,
	at = root,
): Promise<number> =>
	t.as(who, async (ctx) =>
		withTicks(await t.held(ctx, channel), "write")!.post(
			{ root: at, parts: [...parts], audience: "everyone", ...more },
			ctx,
		),
	);
const answer = (option: string, who: PagePerson = t.sam, requestId?: string) =>
	t.as(who, async (ctx) =>
		withTicks(await t.held(ctx, channel), "write")!.answer(
			{ root, goal: 1, question: 1, option, ...(requestId === undefined ? {} : { requestId }) },
			ctx,
		),
	);
const ask = async (options: readonly string[] = ["Left", "Right"]) =>
	t.desk(await chair(), (desk, ctx) =>
		desk.ask({ proof: proof(), text: "Which?", recommendation: "Left: it is shorter.", options: [...options] }, ctx),
	);
type Ctx = Parameters<Parameters<typeof t.as>[1]>[0];
const held = (ctx: Ctx) => ctx.get(Thread, { workspace: t.project, channel, root, screen: "test" });
/** The thread as `who` has it on a page. */
const thread = <T>(who: PiRoamPrincipal, read: (its: Reference<typeof Thread>, ctx: Ctx) => Promise<T>) =>
	t.as(who, async (ctx) => read(await held(ctx), ctx));
const replies = () =>
	thread(t.sam, async (its, ctx) =>
		(await until(its.replies, () => true, within("the replies", ctx))).rows
			.toReversed()
			.map(({ author, parts, pressed }) => [
				author.kind === "person" ? author.name : author.kind === "agent" ? author.handle : "",
				parts.map((part) => (typeof part === "string" ? part : `<${part.label}>`)).join(""),
				pressed,
			]),
	);

describe("a message in a team's thread", () => {
	it("for the team is its input, with its members named as they are; for people it is talk, whomever it names", async () => {
		await post([t.at(builder, "whoever"), " mind the footer"], { to: TEAM });
		await post([t.at(builder), " and ", t.at(tester, "tester"), ", what do you all think?"], {
			to: { kind: "people" },
		});
		await post(["Just talk"]);
		assert.deepEqual(await replies(), [
			["Sam", "<builder> mind the footer", false],
			["Sam", "@builder and @tester, what do you all think?", false],
			["Sam", "Just talk", false],
		]);
		const { said, works } = await team();
		assert.deepEqual([said.map(({ n }) => n), works.length], [[root + 1], 2]);
		const wakes = [{ goal: 1, work: 2, attempt: 1 }];
		const { brief } = await t.desk(await chair(), (desk, ctx) => desk.claim({ ...proof(), wakes }, ctx));
		assert.equal(brief, "Sam: @builder mind the footer");
	});

	it("is refused, and nothing stored, for a handle outside, without Send to all of them, for another goal, or no team", async () => {
		const [pat, vic] = [await t.someone("Pat", "participant"), await t.someone("Vic", "participant")];
		await (
			await t.things()
		).setRole(
			{
				workspace: await sessionOf(reviewer),
				party: { kind: "person", person: vic.person },
				role: "viewer",
				source: { kind: "manual" },
				by: { kind: "manual" },
			},
			context,
		);
		await refused(post([t.at(tester, "tester"), " too"], { to: TEAM }), "invalid", "notInTeam");
		await refused(post(["Hi"], { to: TEAM }, vic), "forbidden", "mayNotSendTeam");
		await refused(post(["Hi"], { to: { kind: "team", goal: 2 } }), "invalid", "teamFinished");
		await refused(post(["Hi"], { to: TEAM }, t.sam, 0), "invalid", "noTeam");
		await refused(post(["Hi"], { answers: 1 }), "invalid", "noTeam");
		await refused(post(["Hi"], { to: TEAM, answers: 1 }), "invalid", "questionClosed");
		// As before there were teams.
		await refused(post([t.at(builder), " hi"]), "invalid", "teamThread");
		await refused(post([t.at(builder), t.at(reviewer), " hi"], {}, t.sam, 0), "invalid", "twoHandles");
		assert.deepEqual([await replies(), (await team()).said], [[], []]);
		assert.equal(await post(["Hi"], { to: TEAM }, pat), root + 1);
	});

	it("sent again under its id is the one there is, and under it for others it is refused", async () => {
		const n = await post(["Hi"], { to: TEAM, requestId: "r1" });
		assert.equal(await post(["Hi"], { to: TEAM, requestId: "r1" }), n);
		await refused(post(["Hi"], { to: { kind: "people" }, requestId: "r1" }), "invalid", "sentOther");
		await refused(post(["Hi"], { requestId: "r1" }), "invalid", "sentOther");
		assert.equal((await team()).said.length, 1);
	});
});

describe("a team a page starts", () => {
	const TWO = () => [t.at(builder), " ", t.at(reviewer, "reviewer"), " count them"];
	it("is of the handles its author was shown, one for each post, however often it is sent", async () => {
		const start = (handles: readonly string[], requestId?: string) =>
			post(
				TWO(),
				{ to: { kind: "start", handles: [...handles] }, ...(requestId === undefined ? {} : { requestId }) },
				t.sam,
				0,
			);
		await refused(start([builder]), "invalid", "teamHandlesDiffer");
		await refused(start([builder, tester]), "invalid", "teamHandlesDiffer");
		assert.deepEqual(await replies(), []);
		// The one of this test fills the channel as it is.
		await refused(start([builder, reviewer]), "invalid", "teamFull");
		await t.as(t.sam, async (ctx) => withTicks(await t.held(ctx, channel), "manage")!.configure({ cap: 9 }, ctx));
		const both = await Promise.all([start([reviewer, builder], "s1"), start([reviewer, builder], "s1")]);
		assert.equal(new Set(both).size, 1);
		const its = (await t.teamOf(channel, both[0]!))!;
		assert.deepEqual([its.team.startedBy.name, its.seats.length], ["Sam", 3]);
		assert.equal(await t.teamOf(channel, both[0]! + 1), null);
	});

	it("is paused, resumed and ended by who started it or a manager alone; the starter also with nothing but Read", async () => {
		const [pat, ann] = [await t.someone("Pat", "participant"), await t.someone("Ann")];
		const does = (who: PagePerson, what: "pause" | "end" | "go on") =>
			t.as(who, async (ctx) => {
				const channelOf = await t.held(ctx, channel);
				if (what === "go on") return withTicks(channelOf, "write")!.goOnTeam({ root }, ctx);
				return withTicks(channelOf, "read")!.holdTeam({ root, how: what }, ctx);
			});
		for (const what of ["pause", "end"] as const) await refused(does(pat, what), "forbidden", "notYourTeam");
		await does(ann, "pause");
		assert.deepEqual([(await team()).team.dispatch, (await team()).team.pausedBy?.name], ["paused", "Ann"]);
		await refused(does(pat, "go on"), "forbidden", "notYourTeam");
		await does(t.sam, "go on");
		assert.equal((await team()).team.dispatch, "open");
		// No worker runs here to say that its seat is idle.
		const idle = { quiet: false, now: "idle", asks: [], stops: 0, at: epochNow() } as const;
		await t.desk(await chair(), (desk, ctx) => desk.tell({ ...idle, asks: [] }, ctx));
		await t.setRole(t.sam, "viewer");
		await does(t.sam, "pause");
		assert.deepEqual(await does(t.sam, "end"), { unconfirmed: [] });
		await t.setRole(t.sam, "editor");
		assert.deepEqual([(await team()).team.outcome, (await team()).team.endedBy?.name], ["cancelled", "Sam"]);
		await refused(does(t.sam, "go on"), "invalid", "teamOver");
		await refused(post(["Hello?"], { to: TEAM }), "invalid", "teamFinished");
	});

	it("isn't had to go on, nor somebody's words answered for, by whoever only tries one of its sessions again", async () => {
		const [pat, ann] = [await t.someone("Pat", "participant"), await t.someone("Ann")];
		const goOn = async (lost: readonly Lost[]) => {
			await t.act(channel, root, "unreachable", [
				(await team()).seats.find(({ handleName }) => handleName === "builder")!.session,
			]);
			const event = (await team()).events.find(({ about }) => about === "unreachable")!;
			await t.called(
				channel,
				ann,
				goOnTeam(root, event.n, { kind: "person", person: ann.person, name: "Ann" }),
				(its) => ({
					look: (now) => Effect.map(its.look(now), (seen) => ({ ...seen, lost })),
				}),
			);
			return team();
		};
		await post(["Look here"], { to: TEAM }, pat);
		const lost = [{ person: pat.person, name: "Pat", right: "send", seat: FACILITATOR }];
		await t.act(channel, root, "pauseFor", [lost]);
		const after = await goOn(lost);
		assert.deepEqual([after.team.dispatch, after.said[0]!.vouchedBy], ["paused", null]);
		assert.deepEqual(
			after.events.map(({ about }) => about),
			["right-lost:send"],
		);
		await t.act(channel, root, "resume", [{ person: ann.person, name: "Ann" }, "manager", lost]);
		await t.act(channel, root, "pause", [null, "main-changed"]);
		assert.equal((await goOn([])).team.dispatch, "open");
	});

	it("goes on after something outside only by who answers for it", async () => {
		const pat = await t.someone("Pat", "participant");
		const heard = [{ entry: 4, by: "person", who: "Pat" }];
		await assert.rejects(t.desk(await chair(), (desk, ctx) => desk.claim({ ...proof(), heard, upTo: 4 }, ctx)));
		const [event] = (await team()).events;
		const goOn = (who: PagePerson) =>
			t.as(who, async (ctx) =>
				withTicks(await t.held(ctx, channel), "write")!.goOnTeam({ root, id: event!.n }, ctx),
			);
		await refused(goOn(pat), "forbidden", "notYourTeam");
		await goOn(t.sam);
		assert.deepEqual((await team()).events, []);
	});
});

describe("a question", () => {
	it("is a message of the team's with its answers to press; the first counts, and the next one is told who gave it", async () => {
		const pat = await t.someone("Pat", "participant");
		await assert.rejects(ask(["One"]), /two or three options/);
		await assert.rejects(ask(["x".repeat(41), "y"]), /at most 40 characters/);
		await ask();
		await assert.rejects(ask(), /open-question/);
		const at = await answer("2", pat, "a1");
		assert.deepEqual(await answer("2", pat, "a1"), at);
		await refused(answer("1"), "invalid", "alreadyAnswered");
		await refused(post(["Left"], { to: TEAM, answers: 1 }), "invalid", "answeredMeanwhile");
		assert.deepEqual(await replies(), [
			["Team", "Which?\n\nLeft: it is shorter.\n\n- Left\n- Right", false],
			["Pat", "Right", true],
		]);
		const shown = await thread(t.sam, async ({ questions }, ctx) =>
			until(questions, ({ rows }) => rows[0]?.state === "answered", within("the answer", ctx)),
		);
		const [{ answeredBy, option, answer: message }] = shown.rows as [(typeof shown.rows)[number]];
		assert.deepEqual([answeredBy?.name, option, message], ["Pat", "2", at.n]);
	});

	it("is answered by words that say so, and a reader without Post can't", async () => {
		await ask([]);
		await post(["Neither: ask again tomorrow"], { to: TEAM, answers: 1 });
		assert.deepEqual(
			(await team()).questions.map(({ state, option }) => [state, option]),
			[["answered", ""]],
		);
		const vic = await t.someone("Vic", "viewer");
		await t.as(vic, async (ctx) => assert.equal(withTicks(await t.held(ctx, channel), "write"), undefined));
	});
});

it("a reader of the channel is told how the team stands, live, and none of what it keeps to itself", async () => {
	const step = {
		member: "builder",
		purpose: "Look at the filter",
		brief: "SECRET brief",
		check: "contrast",
		required: true,
		writes: false,
	};
	await t.desk(await chair(), (desk, ctx) => desk.assign({ proof: proof(), steps: [step], next: null }, ctx));
	const a = await sessionOf(builder);
	await t.desk(a, (desk, ctx) => desk.claim(proof([2]), ctx));
	const vic = await t.someone("Vic", "viewer");
	await t.as(vic, async (ctx) => {
		const { teams: list } = await t.held(ctx, channel);
		const own = await held(ctx);
		const [before] = (await until(list!, ({ rows }) => rows.length === 1, within("the card", ctx))).rows;
		assert.deepEqual(before!.now, { seat: builder, purpose: "Look at the filter" });
		assert.deepEqual(
			[before!.seats.map(({ name }) => name).toSorted(), before!.rechecked],
			[["builder", "reviewer"], true],
		);
		const heard = [{ entry: 4, by: "person", who: "SECRET Pat" }];
		await t.desk(a, (desk, call) =>
			desk.block({ proof: { ...proof(), heard, upTo: 4 }, work: 2, attempt: 1, why: "SECRET why" }, call),
		);
		await t.act(channel, root, "undelivered", [{ work: 2, attempt: 1 }, "SECRET error"]);
		const card = await until(own.team, (its) => its?.parts[0]?.state === "blocked", within("the block", ctx));
		assert.deepEqual(
			[card!.attention.map(({ about, seat }) => [about, seat]), card!.missing],
			[[["outside-input", builder]], [{ check: "contrast", why: "held", seat: builder }]],
		);
		const [now] = (await until(list!, ({ rows }) => rows[0]?.parts[0]?.state === "blocked", within("it here", ctx)))
			.rows;
		assert.deepEqual(now, card);
		const all = JSON.stringify([
			await until(list!, () => true, within("the cards", ctx)),
			card,
			await until(own.questions, () => true, within("the questions", ctx)),
			await until(own.replies, () => true, within("the replies", ctx)),
		]);
		for (const secret of ["SECRET", FACILITATOR_BRIEF.text.slice(0, 40), "faux-1"])
			assert.ok(!all.includes(secret), secret);
	});
});

it("an answer that wasn't confirmed has the team go on for whoever may write, once everybody has their rights", async () => {
	const pat = await t.someone("Pat", "participant");
	const session = await chair();
	await t.desk(session, (desk, ctx) => desk.finish({ proof: proof(), first: 9, outcome: "complete" }, ctx));
	await t.desk(session, (desk, ctx) => desk.unanswered({ first: 9 }, ctx));
	await refused(post(["Hello?"], { to: TEAM }), "invalid", "teamFinished");
	await t.setRole(t.sam, "viewer");
	await refused(t.called(channel, pat, openAgain(root, pat)), "forbidden", "teamLacksRights");
	await t.setRole(t.sam, "editor");
	await t.called(channel, pat, openAgain(root, pat));
	const { team: row, wakes } = await team();
	assert.deepEqual([row.outcome, wakes.map(({ state }) => state)], ["none", ["ready"]]);
	assert.equal(await post(["Thanks"], { to: TEAM }), root + 1);
});

it("a new server compares the teams, and their cards say so", async () => {
	await t.restart();
	await t.as(t.sam, async (ctx) => {
		const its = await held(ctx);
		await until(its.team, (card) => card?.rechecked === true, within("the comparison", ctx));
	});
});
