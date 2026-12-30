// What only Pi's real session workers show of a team at work: which tools a model has and when, what a Stop leaves, what a
// transcript says of who spoke, and a worker that dies. Models answer by a script. Each case takes one team; only the first
// lets the facilitator decide, elsewhere the test gives work in its name, so that a case starts one worker.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId, withTicks } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { ChannelId } from "../contract.ts";
import { guideFor } from "../seat-guide.ts";
import { WakeEntry } from "../team-own.ts";
import { bash, NOT_NEEDED, readBy } from "./runs.ts";
import { SeatProbe } from "./seat-probe.ts";
import {
	CLAIM,
	FINISH,
	isIdle,
	LIST,
	names,
	running,
	script,
	seatsOn,
	step,
	submits,
	submitted,
	tool,
	work,
} from "./seats.ts";
import { hold, proof, soon, teams } from "./teams.ts";

const t = await teams({ idleMs: 200, leaveOut: NOT_NEEDED.filter((name) => name !== "subagents") });
after(() => t.close());
await t.facilitator([]);

const { begun, gone, kill, entries, ofKind, gave, poke, inPage } = seatsOn(t);

it("work goes its whole way: each role has its tools on its first turn, and a result goes on by itself, word for word", async () => {
	const plan = script(
		`const w = ${tool("claim")}; return [w, ${tool("assign", JSON.stringify({ steps: [step("builder", { writes: true })], next: step("reviewer") }))}]`,
	);
	const result = "Nine\tof “nine” 🎨";
	const answer = "It is so.\n\n“9 of 9” 🎨";
	const s = await begun({ builder: [LIST, work(result), "Done."], reviewer: [work("Right"), "Done."], idler: [] }, [
		LIST,
		plan,
		"Planned.",
		FINISH,
		answer,
	]);
	await s.once("the plan", ({ works }) => works.length === 3);
	await s.once("the builder's result", submitted(2));
	await s.once("the reviewer's result", submitted(3));
	const { team } = await s.once("the outcome", ({ team: its }) => its.outcome !== "none");
	const [listed, planned, decided] = await gave(s.chair, 3);
	assert.deepEqual(names(listed), ["ask", "assign", "claim", "finish"]);
	assert.match(planned!, /"goal":"@builder @reviewer @idler count them"/);
	assert.deepEqual(names((await gave(s.of("builder"), 1))[0]), ["block", "claim", "submit"]);
	const [handed] = await gave(s.of("reviewer"), 1);
	const { version } = (await s.team()).works[1]!;
	const given = `"given":[{"from":"builder","version":"${version}","text":${JSON.stringify(result)}}]`;
	assert.ok(handed!.includes(given), handed);
	assert.ok(!handed!.includes("Secret of builder") && !handed!.includes("count them"));
	assert.ok(decided!.includes(JSON.stringify(result)) && decided!.includes('"text":"Right"'), decided);
	assert.deepEqual(
		(await s.team()).works.map(({ state }) => state),
		["seen", "submitted", "submitted", "seen"],
	);
	// Two turns of the facilitator's, none to pass on a result; a member nobody needs reads nothing.
	assert.equal((await ofKind(s.chair, WakeEntry.kind)).length, 2);
	assert.deepEqual(await entries(s.of("idler")), []);
	for (const [session, role] of [
		[s.chair, "facilitator"],
		[s.of("builder"), "member"],
	] as const) {
		const prompt = JSON.stringify((await ofKind(session, "pi.system"))[0]);
		assert.ok(prompt.includes(JSON.stringify(guideFor(role)).slice(1, 200)), "its first prompt says how it works");
	}
	const last = (await entries(s.chair)).at(-1)!;
	assert.deepEqual([team.outcome, await s.posts()], ["complete", [{ kind: "answer", text: answer, entry: last.id }]]);
	assert.deepEqual(await s.shows(), []);
});

describe("the tools", () => {
	it("are waited for on each new worker, whether the last one stopped or died, by a wake and by a run Pi takes up", async () => {
		const s = await begun({
			builder: [work("One"), "Done.", work("Two"), "Done.", CLAIM, bash("sleep 20"), work("Three"), "Done."],
			idler: [],
		});
		const a = s.of("builder");
		await s.give("builder");
		await s.once("the first", submitted(2));
		await gone(a);
		// Its wake isn't sent before they are there: its turn's prompt would say nothing of them.
		let install = await hold("install", a);
		await s.give("builder");
		await install.reached();
		assert.deepEqual(
			(await s.team()).wakes.filter(({ work }) => work === 4).map(({ state }) => state),
			["ready"],
		);
		assert.equal((await ofKind(a, WakeEntry.kind)).length, 1);
		await install.open();
		await s.once("the second", submitted(4));
		await s.give("builder");
		const asked = await soon("the call it sleeps in", async () => {
			const all = await ofKind(a, "pi.assistant");
			return JSON.stringify(all.at(-1)).includes("sleep 20") && all.length;
		});
		await s.once("its worker's word", running("builder"));
		install = await hold("install", a);
		const asking = await hold("asking", a);
		await kill(a);
		// The server starts another by itself, and Pi takes up the run in it: here its model is about to be asked.
		await install.reached();
		await asking.reached();
		await asking.open();
		// Longer than an answer of a model takes that isn't kept from it.
		for (let turn = 0; turn < 10; turn++) await s.team();
		assert.equal((await ofKind(a, "pi.assistant")).length, asked);
		await install.open();
		await s.once("the third", submitted(5));
	});

	it("are a helper's not at all, and a branch's only for the server to refuse", async () => {
		const provider = await t.makeModels(t.project, [LIST, CLAIM, "Report."]);
		const model = { provider, model: ids.model("faux-1"), thinking: "off" };
		const spawn = script(
			`return await tools.pi__subagents__tools__spawn(${JSON.stringify({ name: "scout", task: "Help.", model })})`,
		);
		const s = await begun({ builder: [spawn, "I asked.", "Hm.", CLAIM, "Hm."], idler: [] });
		const a = s.of("builder");
		await poke(a);
		const helper = /"conversation":"(\d+)"/.exec((await gave(a, 1))[0]!)![1]!;
		const [listed, claimed] = await gave(a, 2, helper);
		assert.deepEqual(names(listed), []);
		assert.match(claimed!, /REFUSED .*does not exist/);
		assert.ok(!JSON.stringify(await ofKind(a, "pi.system", helper)).includes("You are a seat in a team"));
		// A branch from before its answer to the report would have another script to go by.
		await soon("its word on the report", async () => (await ofKind(a, "pi.assistant")).length === 3);
		await s.once("it idle", isIdle("builder"));
		const fork = await t.asServer(async (ctx) => (await ctx.get(SeatProbe, { session: a })).fork({}, ctx));
		await poke(a, fork);
		const last = await soon("the branch's claim", async () =>
			(await ofKind(a, "pi.tool-result", fork)).map(readBy).findLast((each) => each.includes("REFUSED")),
		);
		assert.match(last, /not-the-main-conversation/);
		// Made the main one it is another conversation than the one the seat was given to.
		await t.agent(a, (agent, ctx) => withTicks(agent, "configure")!.setMain({ conversation: fork as never }, ctx));
		await s.give("builder");
		await s.once("the wake held", ({ wakes }) => wakes.some(({ state }) => state === "sent"));
		await assert.rejects(
			t.desk(a, (desk, ctx) => desk.claim(proof([2]), ctx)),
			/main-changed/,
		);
		assert.equal((await s.team()).team.dispatch, "paused");
	});
});

it("a Stop leaves the wake in the queue, whose late turn gets nothing until a person looked; no worker is started for it", async () => {
	const s = await begun({ builder: [bash("sleep 20"), CLAIM, "Hm.", work("A"), "Done."], idler: [] });
	const a = s.of("builder");
	await poke(a);
	await s.once("the seat at work", running("builder"));
	await s.give("builder");
	await s.once("the wake sent", ({ wakes }) => wakes.some(({ state }) => state === "sent"));
	await inPage(t.sam, a, null);
	await s.once("the Stop", ({ works }) => works[1]!.state === "stopped");
	await gone(a);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(await s.shows(), ["stopped"]);
	await poke(a);
	assert.match((await gave(a, 2))[1]!, /REFUSED channels: stopped: A person stopped you/);
	assert.ok(!JSON.stringify(await entries(a)).includes("Secret of"));
	await s.once("it idle", isIdle("builder"));
	assert.deepEqual(await s.review("builder"), { done: true });
	await s.once("the result", submitted(2));
});

it("the end of a team stops a seat's busy helper too, and names who doesn't say that they stopped", async () => {
	const provider = await t.makeModels(t.project, [bash("sleep 20"), "Report."]);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" };
	const spawn = script(
		`return await tools.pi__subagents__tools__spawn(${JSON.stringify({ name: "scout", task: "Help.", model })})`,
	);
	const end = (channel: ChannelId, root: number) =>
		t.as(t.sam, async (ctx) => withTicks(await t.held(ctx, channel), "read")!.holdTeam({ root, how: "end" }, ctx));
	const s = await begun({ builder: [spawn, "I asked."], idler: [] });
	const a = s.of("builder");
	await poke(a);
	const helper = /"conversation":"(\d+)"/.exec((await gave(a, 1))[0]!)![1]!;
	await soon("the helper at work", async () => (await ofKind(a, "pi.assistant", helper)).length === 1);
	await soon("the seat to be done", async () => (await ofKind(a, "pi.assistant")).length === 2);
	assert.deepEqual(await end(s.channel, s.root), { unconfirmed: [] });
	assert.ok(!JSON.stringify(await entries(a, helper)).includes("Report."));

	const other = await begun({ builder: [bash("sleep 20")], idler: [] });
	const frozen = other.of("builder");
	await poke(frozen);
	await other.once("it at work", running("builder"));
	const its = (await t.server().workers(context))[frozen];
	assert.ok(its !== undefined && "pid" in its);
	process.kill(its.pid, "SIGSTOP");
	try {
		assert.deepEqual(await end(other.channel, other.root), { unconfirmed: ["builder"] });
		assert.deepEqual(await other.shows(), ["stop-unconfirmed"]);
	} finally {
		process.kill(its.pid, "SIGCONT");
	}
});

it("a seat whose reports fail for long still tells what it does once they come through", async () => {
	const s = await begun({ builder: [work("One"), "Done."], idler: [] });
	const a = s.of("builder");
	const asked = await hold("asking", a);
	let failed = 0;
	const telling = Symbol.for("telling");
	Object.assign(globalThis, {
		[telling]: (session: SessionId) => {
			if (session !== a) return;
			failed++;
			throw new Error("not now");
		},
	});
	try {
		await s.give("builder");
		await asked.reached();
		await soon("more failures than a few", async () => failed > 6);
	} finally {
		Object.assign(globalThis, { [telling]: undefined });
	}
	// It stands still meanwhile: nothing newer has it tell anew.
	await s.once("what it does", ({ seats }) => seats.some(({ session, toldAt }) => session === a && toldAt > 0));
	await asked.open();
	await s.once("its result", submitted(2));
});

it("what somebody writes to a seat or its helper holds its result; its own helper's report doesn't", async () => {
	const provider = await t.makeModels(t.project, ["Report.", "Aye."]);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" };
	const spawn = script(
		`return await tools.pi__subagents__tools__spawn(${JSON.stringify({ name: "scout", task: "Help.", model })})`,
	);
	const again = script(`const w = ${tool("claim")}; return ${submits("One")}`);
	const s = await begun({
		builder: [CLAIM, spawn, "I wait.", again, "Done.", CLAIM, bash("sleep 0.6"), CLAIM, "Done."],
		idler: [],
	});
	const a = s.of("builder");
	await s.give("builder");
	await s.once("the result after the report", submitted(2));
	const helper = /"conversation":"(\d+)"/.exec((await gave(a, 2))[1]!)![1]!;
	const pat = await t.someone("Pat", "participant");
	await s.give("builder");
	await gave(a, 4);
	// While the seat is at work.
	await inPage(pat, a, "Rather this", helper);
	await soon("the helper's word", async () => (await ofKind(a, "pi.assistant", helper)).length === 2);
	// Claimed again it is refused; what it hands in by what it was given before is held.
	assert.match((await gave(a, 6))[5]!, /REFUSED channels: outside-input/);
	const upTo = (await s.team()).seats.find(({ session }) => session === a)!.heardUpTo;
	assert.deepEqual(await s.shows(), ["outside-input person:Pat to its helper scout"]);
	const held = await t.desk(a, (desk, ctx) =>
		desk.submit({ proof: proof([], { upTo }), work: 4, attempt: 1, result: "Two" }, ctx),
	);
	assert.deepEqual(held, { state: "held" });
	await s.review("builder");
	await s.once("it handed on", submitted(4));
});
