// What a seat gets and may do as Pi's roles, sessions and links are now, on Pi's real server. No wake goes out and no
// worker starts: the test says over a seat's own link what its worker's code would. The rules are team-rules.test.ts's.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId, withTicks } from "@earendil-works/pi-roam/v1";
import { type PagePerson, refused } from "@earendil-works/pi-roam/v1/testing";
import type { ChannelId, HandleId } from "../contract.ts";
import { ChannelStore } from "../store.ts";
import type { Proof } from "../team-own.ts";
import type { ActArgs, TeamActs } from "../team-rows.ts";
import { FACILITATOR, type Team } from "../team-rules.ts";
import { startTeam } from "../team-starting.ts";
import { hold, proof, soon, teams } from "./teams.ts";

const t = await teams({ asleep: true });
after(() => t.close());
let builder: HandleId;
let reviewer: HandleId;
let channel: ChannelId;
before(async () => {
	await t.facilitator([]);
	[builder, reviewer] = [await t.handle("builder", []), await t.handle("reviewer", [])];
});
beforeEach(async () => {
	channel = await t.makeChannel("teams", t.project);
});

/** A team whose facilitator claimed the goal, and its sessions. */
async function begun(who = t.sam) {
	const parts = [t.at(builder), " ", t.at(reviewer, "reviewer"), " fix it"];
	const root = await t.called(channel, who, startTeam(who, { root: 0, parts }));
	const team = () => t.teamOf(channel, root) as Promise<Team>;
	const seats = Object.fromEntries((await team()).seats.map(({ seat, session }) => [seat, session]));
	const [chair, a, b] = [seats[FACILITATOR]!, seats[builder]!, seats[reviewer]!];
	await t.desk(chair, (desk, ctx) => desk.claim(proof([1]), ctx));
	const step = (member: string) => ({
		member,
		purpose: "Look",
		brief: `Secret of ${member}`,
		check: "",
		required: false,
		writes: false,
	});
	return {
		root,
		team,
		chair,
		a,
		b,
		step,
		assign: (members: readonly string[], next: string | null = null) =>
			t.desk(chair, (desk, ctx) =>
				desk.assign({ proof: proof(), steps: members.map(step), next: next === null ? null : step(next) }, ctx),
			),
		claim: (session: SessionId, work: number) => t.desk(session, (desk, ctx) => desk.claim(proof([work]), ctx)),
		submit: (session: SessionId, work: number, more: Partial<Proof> = {}) =>
			t.desk(session, (desk, ctx) =>
				desk.submit({ proof: proof([], more), work, attempt: 1, result: `R${work}` }, ctx),
			),
		shows: async () => (await team()).events.map(({ about, who }) => `${about} ${who}`.trim()).toSorted(),
		states: async () => (await team()).works.map(({ state }) => state),
		/** Writes to the team as a person does. */
		tell: (who: PagePerson, words: string) =>
			t.as(who, async (ctx) =>
				withTicks(await t.held(ctx, channel), "write")!.post(
					{ root, parts: [words], audience: "everyone", to: { kind: "team", goal: 1 } },
					ctx,
				),
			),
		act: <A extends keyof TeamActs>(act: A, args: ActArgs<A>) => t.act(channel, root, act, args),
	};
}
const REFUSED = (why: string) => new RegExp(`channels: ${why}:`);

describe("a seat", () => {
	it("is known by its link and its main conversation alone, and gets what its role may have", async () => {
		const s = await begun();
		await s.assign(["builder"], "reviewer");
		await refused(
			t.desk(s.a, (desk, ctx) => desk.claim(proof([2]), ctx), s.b),
			"forbidden",
		);
		await assert.rejects(s.claim(s.b, 2), REFUSED("nothing"));
		await assert.rejects(
			t.desk(s.a, (desk, ctx) => desk.claim({ ...proof([2]), conversation: "2" }, ctx)),
			REFUSED("not-the-main-conversation"),
		);
		await assert.rejects(
			t.desk(s.a, (desk, ctx) => desk.assign({ proof: proof(), steps: [s.step("reviewer")], next: null }, ctx)),
			REFUSED("not-the-facilitator"),
		);
		const brief = await s.claim(s.a, 2);
		assert.deepEqual([brief.brief, brief.goal, brief.said, brief.members], ["Secret of builder", "", [], []]);
		assert.deepEqual(await s.submit(s.a, 2), { state: "submitted" });
		// Its result is the next one's, in the commit that took it, and nobody else is woken.
		assert.deepEqual(await s.states(), ["claimed", "submitted", "queued"]);
		assert.deepEqual(
			(await s.claim(s.b, 3)).given.map(({ from, text }) => [from, text]),
			[["builder", "R2"]],
		);
		await s.submit(s.b, 3);
		const { given, goal, members } = await s.claim(s.chair, 4);
		assert.deepEqual([given.map(({ text }) => text), goal], [["R2", "R3"], "@builder @reviewer fix it"]);
		assert.deepEqual(members, [
			{ name: "builder", busy: false },
			{ name: "reviewer", busy: false },
		]);
	});
});

describe("a right that goes", () => {
	it("before a claim, a result or new work stops it, and what is handed in is kept", async () => {
		const ann = await t.someone("Ann");
		const s = await begun(ann);
		await s.assign(["builder"], "reviewer");
		await t.setRole(ann, "participant");
		await assert.rejects(s.claim(s.a, 2), REFUSED("right-lost"));
		assert.deepEqual(await s.shows(), ["right-lost:make Ann"]);
		await t.setRole(ann, "editor");
		await s.act("resume", [{ person: ann.person, name: "Ann" }, "starter", []]);
		await t.desk(s.a, (desk, ctx) => desk.claim({ ...proof(), wakes: [{ goal: 1, work: 2, attempt: 2 }] }, ctx));
		await t.setRole(ann, "viewer");
		const handed = await t.desk(s.a, (desk, ctx) =>
			desk.submit({ proof: proof(), work: 2, attempt: 2, result: "Nine" }, ctx),
		);
		assert.deepEqual([handed, await s.states()], [{ state: "held" }, ["claimed", "held", "waiting"]]);
		await assert.rejects(s.assign(["reviewer"]), REFUSED("right-lost"));
	});

	it("between a claim and its answer keeps the brief here", async () => {
		const ann = await t.someone("Ann");
		const s = await begun(ann);
		await s.assign(["builder"]);
		const at = await hold("claimed", s.a);
		const claiming = s.claim(s.a, 2);
		claiming.catch(() => {});
		await at.reached();
		await t.setRole(ann, "viewer");
		await at.open();
		await assert.rejects(claiming, (error: Error) => !error.message.includes("Secret"));
		assert.deepEqual(await s.states(), ["claimed", "queued"]);
	});

	it("of somebody whose words go out counts too, also for what they wrote before: until who started it answers", async () => {
		const pat = await t.someone("Pat", "participant");
		const s = await begun();
		const [by, sam] = [
			{ person: pat.person, name: "Pat" },
			{ person: t.sam.person, name: "Sam" },
		];
		await s.tell(pat, "Mind the footer");
		assert.equal((await s.claim(s.chair, 2)).brief, "Pat: Mind the footer");
		await s.tell(t.sam, "And hurry");
		await t.setRole(pat, "viewer");
		await assert.rejects(s.claim(s.chair, 3), REFUSED("right-lost"));
		assert.deepEqual(await s.shows(), ["right-lost:send Pat"]);
		const lost = [{ ...by, right: "send", seat: FACILITATOR }];
		await s.act("resume", [sam, "starter", lost]);
		const wakes = [{ goal: 1, work: 3, attempt: 2 }];
		const { said } = await t.desk(s.chair, (desk, ctx) => desk.claim({ ...proof(), wakes }, ctx));
		assert.deepEqual(said, ["Pat: Mind the footer"]);
	});
});

describe("a session elsewhere", () => {
	it("holds its seat at once, by Pi's own word, and the other goes on", async () => {
		const s = await begun();
		await s.assign(["builder", "reviewer"]);
		const things = await t.things();
		await things.setArchived({ parent: t.project, workspace: s.a, archived: true }, context);
		await soon("the archive", async () => (await s.shows()).includes("seat-archived"));
		const other = await t.makeProject("Elsewhere");
		await things.moveWorkspace({ parent: t.project, workspace: s.b, to: other }, context);
		await soon("the move", async () => (await s.shows()).includes("seat-moved"));
		const wakes = () =>
			t.asServer(async (ctx) => (await (await ctx.get(ChannelStore, {})).wakes.ready.page({}, 100, ctx)).items);
		assert.ok(!(await wakes()).some((wake) => wake.channel === channel), "neither is in the way of others");
		await things.moveWorkspace({ parent: other, workspace: s.b, to: t.project }, context);
		assert.deepEqual(
			await s.act("review", [reviewer, { person: t.sam.person, name: "Sam" }, "writer", { main: "1", away: [] }]),
			{ done: true },
		);
		assert.deepEqual((await wakes()).map(({ work, attempt }) => [work, attempt]).slice(-1), [[3, 2]]);
	});
});

it("a new server gives and sends nothing before it compared each team with what is there now", async () => {
	const [ann, zoe] = [await t.someone("Ann"), await t.someone("Zoe")];
	const [fine, lost, away] = [await begun(), await begun(ann), await begun(zoe)];
	for (const each of [fine, lost, away]) await each.assign(["builder"]);
	await t.setRole(ann, "viewer");
	await (await t.things()).setArchived({ parent: t.project, workspace: away.a, archived: true }, context);
	const before = (await fine.team()).team.recheckedBy;
	await t.restart();
	assert.notEqual((await fine.team()).team.recheckedBy, before);
	const wakes = async (its: typeof fine) => (await its.team()).wakes.map(({ state }) => state);
	assert.deepEqual([await wakes(fine), await wakes(lost), await wakes(away)], [["ready"], ["held"], ["held"]]);
	assert.deepEqual([await fine.shows(), await away.shows()], [[], ["seat-archived"]]);
	assert.ok((await lost.shows()).every((each) => each.startsWith("right-lost:")));
	assert.equal((await fine.claim(fine.a, 2)).brief, "Secret of builder");
});
