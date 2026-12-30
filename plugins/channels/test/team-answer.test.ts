// How a run that called `finish` ends, by Pi's real workers: which ends are an answer, and that everything dying at any
// step loses none and posts none twice. And what a seat over a longer time does: it forgets its brief, and waits for an
// approval. The teams of a case go on side by side, and die together.
import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import {
	type KindName,
	Request,
	type RequestId,
	type SessionId,
	withTicks,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { openAgain } from "../team-starting.ts";
import { cutOff, models, SUMMARY, THINKS } from "./models.ts";
import { bash, NOT_NEEDED, readBy } from "./runs.ts";
import { CLAIM, FINISH, script, seatsOn, submits, submitted, tool, work } from "./seats.ts";
import { type At, hold, letGo, soon, teams } from "./teams.ts";

const approvals = await mkdtemp(join(tmpdir(), "channels-approvals-"));
after(() => rm(approvals, { recursive: true, force: true }));
const RECIPE = "../../../node_modules/@earendil-works/pi-roam/docs/recipes/rc-approvals";
await cp(join(import.meta.dirname, RECIPE), join(approvals, "rc-approvals"), { recursive: true });

const t = await teams({
	idleMs: 200,
	models: await models(),
	plugins: [join(approvals, "rc-approvals")],
	leaveOut: NOT_NEEDED.filter((name) => name !== "subagents"),
});
after(() => t.close());
await t.facilitator([]);
const { begun, gone, ofKind, entries, gave, inPage } = seatsOn(t);

const ANSWER = "It is so.";
const TWO = { builder: [], reviewer: [] };
const said = async (session: SessionId) => (await entries(session)).map(readBy);

it("only words said to their end are an answer: not a cut-off, a thought, a failure or a Stop; nor is what comes next", async () => {
	const ends: Record<string, readonly string[]> = {
		"a cut-off": [FINISH, cutOff("It is")],
		"a thought": [FINISH, THINKS],
		"a failure": [FINISH, "\u0001calls broken"],
		"a Stop": [FINISH, bash("sleep 20")],
	};
	const all: [string, Awaited<ReturnType<typeof begun>>][] = [];
	// One after the other: the project's own model is each one's facilitator's.
	for (const [what, answers] of Object.entries(ends))
		all.push([what, await begun(TWO, [...answers, "Something else.", FINISH, ANSWER])]);
	await Promise.all(
		all.map(async ([what, s]) => {
			if (what === "a Stop") {
				await s.once("its finish", ({ team }) => team.finish?.state === "accepted");
				await inPage(t.sam, s.chair, null);
			}
			await s.once(`${what} told`, ({ team }) => team.outcome === "unconfirmed");
			await inPage(t.sam, s.chair, "And?");
			// A model that failed says nothing next.
			if (what !== "a failure")
				await soon("what it says next", async () => (await said(s.chair)).includes("Something else."));
			assert.deepEqual([(await s.team()).team.outcome, await s.posts()], ["unconfirmed", []], what);
			if (what === "a failure") return;
			// Somebody has it look again; what was said to it in its session is somebody's to look at first.
			await t.called(s.channel, t.sam, openAgain(s.root, t.sam));
			const again = await s.once("it held or at work", ({ works }) => works.length === 2);
			assert.equal(again.team.outcome, "none");
			await s.once("what was said to it seen", ({ events }) =>
				events.some(({ about }) => about === "outside-input"),
			);
			assert.deepEqual(await s.posts(), [], what);
		}),
	);
});

it("a seat that forgot its brief gets the same again: it is reminded once, and then a person has it go on", async () => {
	const s = await begun({ builder: [CLAIM, "Hm.", CLAIM, "Hm.", work("A"), "Done."], reviewer: [] });
	const a = s.of("builder");
	await s.give("builder");
	await s.once("a person to look", ({ events }) => events.some(({ about }) => about === "no-result"));
	const [first, again] = await gave(a, 2);
	const brief = (text: string) => JSON.parse(text.slice(text.indexOf("{"))) as object;
	assert.deepEqual(brief(again!), { ...brief(first!), duplicate: true }, "the reminder's");
	await t.as(t.sam, async (ctx) => {
		const conversation = "1" as never;
		const agent = await ctx.get((await import("@earendil-works/pi-roam/v1/sessions")).AgentKind.contract, {
			workspace: a,
			thing: (await t.agentOf(a)) as never,
		});
		await withTicks(agent, "configure")!.setCompaction({ conversation, compaction: { keepRecentTokens: 1 } }, ctx);
		const feed = await ctx.get(AgentConversation, { session: a, conversation });
		await withTicks(feed, "configure")!.compact({}, ctx);
	});
	const all = await entries(a);
	const summary = all.findLast(({ kind }) => kind === "pi.compaction") as (typeof all)[number] & { head: number };
	const left = all
		.filter(({ id }) => id >= summary.head)
		.map(readBy)
		.join();
	assert.ok(left.includes(SUMMARY) && !left.includes("Secret of"), "forgotten");
	await s.review("builder");
	await s.once("the result", submitted(2));
	assert.match((await gave(a, 3))[2]!, /Secret of builder/);
});

it("a call that waits for an approval lets its worker go and is no silence; a yes brings both back", async () => {
	await t.as(t.by, async (ctx) => {
		const place = withTicks(await ctx.get(Workspace, { workspace: t.project }), "make")!;
		const input = { rules: "ask touch *\notherwise allow\n" };
		await place.makeThing({ kind: "acme.approvals.rules" as KindName, name: "Rules", input }, ctx);
	});
	const hand = script(`const w = ${tool("claim")}; return ${submits("A")}`);
	const s = await begun({ builder: [CLAIM, bash("touch approved.txt"), hand, "Done."], reviewer: [] });
	const a = s.of("builder");
	await s.give("builder");
	await s.once("the question", ({ events }) => events.some(({ about }) => about === "asks"));
	await gone(a);
	assert.deepEqual(await s.shows(), ["asks acme.approvals.bash"]);
	const [card] = await ofKind(a, "pi.things.request");
	const { request } = card!.data as { request: RequestId };
	await t.as(t.sam, async (ctx) =>
		(await ctx.get(Request, { request })).answer?.({ answer: { allow: true } as never }, ctx),
	);
	await s.once("the result", submitted(2));
	await s.once("nothing left to answer", ({ events }) => events.length === 0);
});

it("everything dying at any step around an answer, a claim or a result loses none and does none twice", async () => {
	const steps: At[] = ["marked", "reporting", "posted", "reported"];
	const answering: { at: At; s: Awaited<ReturnType<typeof begun>> }[] = [];
	for (const at of steps) {
		let held: Awaited<ReturnType<typeof hold>> | undefined;
		const s = await begun(TWO, [FINISH, ANSWER], async (seats) => {
			held = await hold(at, seats.find(({ handle }) => handle === "")!.session);
		});
		await held!.reached();
		answering.push({ at, s });
	}
	const working: { at: At; s: Awaited<ReturnType<typeof begun>> }[] = [];
	for (const at of ["claimed", "submitted"] as const) {
		const submit = script(`return ${tool("submit", `{ work: 2, attempt: 1, result: "A" }`)}`);
		const s = await begun({
			builder: at === "claimed" ? [CLAIM, CLAIM, submit, "Done."] : [CLAIM, submit, "Done."],
			reviewer: [],
		});
		const held = await hold(at, s.of("builder"));
		await s.give("builder");
		await held.reached();
		working.push({ at, s });
	}
	await t.crash(letGo);
	await Promise.all([
		...answering.map(async ({ at, s }) => {
			await s.once(`the answer after ${at}`, ({ team }) => team.outcome !== "none");
			const entry = (await entries(s.chair)).find((each) => readBy(each) === ANSWER)!;
			assert.deepEqual(await s.posts(), [{ kind: "answer", text: ANSWER, entry: entry.id }], at);
		}),
		...working.map(async ({ at, s }) => {
			const { works, events } = await s.once(`the result after ${at}`, submitted(2));
			assert.equal(works[1]!.attempt, 1, at);
			assert.deepEqual(events, [], at);
		}),
	]);
});
