// What only Pi's real session workers show of a team at work: which tools a model has and when, what a Stop leaves, what a
// transcript says of who spoke, and a worker that dies. Models answer by a script. Each case takes one team; only the first
// lets the facilitator decide, elsewhere the test gives work in its name, so that a case starts one worker.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type PluginName,
	type SessionId,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { AgentConversation, type SendPart, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import type { ChannelId } from "../contract.ts";
import { guideFor } from "../seat-guide.ts";
import { WakeEntry } from "../team-own.ts";
import { FACILITATOR, type Team } from "../team-rules.ts";
import { startTeam } from "../team-starting.ts";
import { bash, NOT_NEEDED, readBy, script as plain } from "./runs.ts";
import { SeatProbe } from "./seat-probe.ts";
import { hold, proof, soon, teams } from "./teams.ts";

const t = await teams({ idleMs: 200, leaveOut: NOT_NEEDED.filter((name) => name !== "subagents") });
after(() => t.close());
await t.facilitator([]);

const NS = "regolith__channels__seat";
/** A script's answer that runs `code`; a refusal comes back as its words. */
const script = (code: string) => plain(`try { ${code} } catch (error) { return "REFUSED " + error.message }`);
const tool = (name: string, args = "{}") => `await tools.${NS}__${name}(${args})`;
const LIST = script(`return await api("${NS}")`);
const CLAIM = script(`return ${tool("claim")}`);
const submits = (result: string) =>
	tool("submit", `{ work: w.work, attempt: w.attempt, result: ${JSON.stringify(result)} }`);
/** Claims, and hands in `result`. */
const work = (result: string) => script(`const w = ${tool("claim")}; return [w, ${submits(result)}]`);
const names = (text: string | undefined) =>
	[...(text ?? "").matchAll(new RegExp(`tools\\.${NS}__(\\w+)\\(`, "g"))].map(([, name]) => name).toSorted();
const step = (member: string, more: object = {}) => ({
	member,
	purpose: `For ${member}`,
	brief: `Secret of ${member}`,
	check: "",
	required: false,
	writes: false,
	...more,
});

/** A team of members that answer by their scripts. Without `facilitator` the test does that one's part. */
async function begun(members: Record<string, readonly string[]>, facilitator?: readonly string[]) {
	const channel: ChannelId = await t.makeChannel("teams", t.project);
	if (facilitator === undefined) t.quiet.add(channel);
	else await t.facilitator(facilitator);
	const parts: SendPart[] = [];
	for (const [name, answers] of Object.entries(members)) parts.push(t.at(await t.handle(name, answers), name), " ");
	const root = await t.called(channel, t.sam, startTeam(t.sam, { root: 0, parts: [...parts, "count them"] }));
	const team = () => t.teamOf(channel, root) as Promise<Team>;
	const { seats } = await team();
	const chair = seats.find(({ seat }) => seat === FACILITATOR)!.session;
	const idOf = (name: string) => seats.find(({ handleName }) => handleName === name)!;
	if (facilitator === undefined) await t.desk(chair, (desk, ctx) => desk.claim(proof([1]), ctx));
	return {
		channel,
		root,
		team,
		chair,
		of: (name: string) => idOf(name).session,
		/** Gives `member` work, as the facilitator. */
		give: (member: string) =>
			t.desk(chair, (desk, ctx) => desk.assign({ proof: proof(), steps: [step(member)], next: null }, ctx)),
		/** The team, once `done`. */
		once: (what: string, done: (team: Team) => boolean) =>
			soon(what, async () => {
				const now = await team();
				return done(now) && now;
			}),
		shows: async () => (await team()).events.map(({ about, who }) => `${about} ${who}`.trim()),
		review: (member: string) =>
			t.act(channel, root, "review", [
				idOf(member).seat,
				{ person: t.sam.person, name: "Sam" },
				"starter",
				{ main: "1", away: [] },
			]),
	};
}
const submitted =
	(n: number) =>
	({ works }: Team) =>
		works.find((each) => each.n === n)?.state === "submitted";

const runtime = () => t.server().host.registry(ServerRuntime, context);
/** Once a session has no worker. */
const gone = (session: SessionId) =>
	soon("the worker to be gone", async () => {
		const { value } = await runtime();
		return !(session in (await t.server().workers(context))) && value.currentWorker(session) === undefined;
	});
const kill = async (session: SessionId) => {
	const its = (await t.server().workers(context))[session];
	assert.ok(its !== undefined && "pid" in its, "a worker to kill");
	process.kill(its.pid, "SIGKILL");
};
const entries = (session: SessionId, conversation = "1"): Promise<EntryRecord[]> =>
	t.asServer(async (ctx) => {
		const at = { session, conversation: conversation as never };
		return (await withTicks(await ctx.get(AgentConversation, at), "read")!.entries({ limit: 100 }, ctx))
			.items as EntryRecord[];
	});
const ofKind = async (session: SessionId, kind: string, conversation?: string) =>
	(await entries(session, conversation)).filter((entry) => entry.kind === kind);
/** What its tools gave, once there are `count` answers. */
const gave = (session: SessionId, count: number, conversation?: string) =>
	soon(`${count} tool results`, async () => {
		const all = (await ofKind(session, "pi.tool-result", conversation)).map(readBy);
		return all.length >= count && all;
	});
/** Starts a turn with an input that is no wake and says nothing. */
const poke = (session: SessionId, conversation?: string) =>
	t.asServer(async (ctx) => {
		const author = { kind: "plugin", plugin: "regolith.channels" as PluginName, name: "Team" } as const;
		const entry = { kind: WakeEntry.kind, data: { goal: 0, work: 0, attempt: 0 } };
		const to = conversation === undefined ? {} : { conversation: conversation as never };
		const held = await ctx.get(SessionControl, { session });
		await held.send({ text: "Go", author, requestId: uuidv7(), entry, ...to }, ctx);
	});
/** Writes in the session's conversation as a person does in its page, or presses Stop there (null). */
const inPage = (who: PiRoamPrincipal, session: SessionId, words: string | null, conversation = "1") =>
	t.as(who, async (ctx) => {
		const feed = await ctx.get(AgentConversation, { session, conversation: conversation as never });
		if (words === null) await withTicks(feed, "stop")!.abort(ctx);
		else await withTicks(feed, "send")!.submit({ parts: [words], whenBusy: "steer", requestId: uuidv7() }, ctx);
	});
const running = (name: string) => (team: Team) =>
	team.seats.some(({ handleName, now }) => handleName === name && now === "running");
const isIdle = (name: string) => (team: Team) =>
	team.seats.some(({ handleName, now }) => handleName === name && now === "idle");

it("work goes its whole way: each role has its tools on its first turn, and a result goes on by itself, word for word", async () => {
	const plan = script(
		`const w = ${tool("claim")}; return [w, ${tool("assign", JSON.stringify({ steps: [step("builder", { writes: true })], next: step("reviewer") }))}]`,
	);
	const result = "Nine\tof “nine” 🎨";
	const s = await begun({ builder: [LIST, work(result), "Done."], reviewer: [work("Right"), "Done."], idler: [] }, [
		LIST,
		plan,
		"Planned.",
		CLAIM,
		"Good.",
	]);
	await s.once("the reviewer's result", submitted(3));
	await soon("the facilitator's second turn", async () => (await ofKind(s.chair, "pi.assistant")).length === 5);
	const [listed, planned, decided] = await gave(s.chair, 3);
	assert.deepEqual(names(listed), ["assign", "claim"]);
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
		["seen", "submitted", "submitted", "claimed"],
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

it("what somebody writes to a seat or its helper holds its result; its own helper's report doesn't", async () => {
	const provider = await t.makeModels(t.project, ["Report.", "Aye."]);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" };
	const spawn = script(
		`return await tools.pi__subagents__tools__spawn(${JSON.stringify({ name: "scout", task: "Help.", model })})`,
	);
	const again = script(`const w = ${tool("claim")}; return ${submits("One")}`);
	const s = await begun({
		builder: [CLAIM, spawn, "I wait.", again, "Done.", CLAIM, "I wait.", again, "Done."],
		idler: [],
	});
	const a = s.of("builder");
	await s.give("builder");
	await s.once("the result after the report", submitted(2));
	const helper = /"conversation":"(\d+)"/.exec((await gave(a, 2))[1]!)![1]!;
	await s.give("builder");
	await gave(a, 4);
	await s.once("it idle", isIdle("builder"));
	const pat = await t.someone("Pat", "participant");
	await inPage(pat, a, "Rather this", helper);
	await soon("the helper's word", async () => (await ofKind(a, "pi.assistant", helper)).length === 2);
	await poke(a);
	// Claimed again it is refused, so what it hands in is by what it was given before.
	assert.match((await gave(a, 5))[4]!, /REFUSED channels: outside-input/);
	const upTo = (await s.team()).seats.find(({ session }) => session === a)!.heardUpTo;
	assert.deepEqual(await s.shows(), ["outside-input person:Pat to its helper scout"]);
	const held = await t.desk(a, (desk, ctx) =>
		desk.submit({ proof: proof([], { upTo }), work: 4, attempt: 1, result: "Two" }, ctx),
	);
	assert.deepEqual(held, { state: "held" });
	await s.review("builder");
	await s.once("it handed on", submitted(4));
});
