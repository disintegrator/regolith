// Seats at work on Pi's real session workers, for the tests that have some: what their models are scripted to do, and what
// a test sees and does of a session.
import assert from "node:assert/strict";
import {
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type PluginName,
	type SessionId,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, type SendPart, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import * as Effect from "effect/Effect";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { wordsOf } from "../agent-text.ts";
import type { ChannelId } from "../contract.ts";
import { ChannelStore } from "../store.ts";
import { WakeEntry } from "../team-own.ts";
import { FACILITATOR, type Team } from "../team-rules.ts";
import { startTeam } from "../team-starting.ts";
import { readBy, script as plain } from "./runs.ts";
import { proof, soon, type teams } from "./teams.ts";

export const NS = "regolith__channels__seat";
/** A script's answer that runs `code`; a refusal comes back as its words. */
export const script = (code: string) => plain(`try { ${code} } catch (error) { return "REFUSED " + error.message }`);
export const tool = (name: string, args = "{}") => `await tools.${NS}__${name}(${args})`;
export const LIST = script(`return await api("${NS}")`);
export const CLAIM = script(`return ${tool("claim")}`);
export const submits = (result: string) =>
	tool("submit", `{ work: w.work, attempt: w.attempt, result: ${JSON.stringify(result)} }`);
/** Claims, and hands in `result`. */
export const work = (result: string) => script(`const w = ${tool("claim")}; return [w, ${submits(result)}]`);
/** Claims, and finishes: what it says next is the answer. */
export const FINISH = script(`const w = ${tool("claim")}; return [w, ${tool("finish", `{ outcome: "complete" }`)}]`);
export const names = (text: string | undefined) =>
	[...(text ?? "").matchAll(new RegExp(`tools\\.${NS}__(\\w+)\\(`, "g"))].map(([, name]) => name).toSorted();
export const step = (member: string, more: object = {}) => ({
	member,
	purpose: `For ${member}`,
	brief: `Secret of ${member}`,
	check: "",
	required: false,
	writes: false,
	...more,
});

export const submitted =
	(n: number) =>
	({ works }: Team) =>
		works.find((each) => each.n === n)?.state === "submitted";
export const running = (name: string) => (team: Team) =>
	team.seats.some(({ handleName, now }) => handleName === name && now === "running");
export const isIdle = (name: string) => (team: Team) =>
	team.seats.some(({ handleName, now }) => handleName === name && now === "idle");

export function seatsOn(t: Awaited<ReturnType<typeof teams>>) {
	/** A team of members that answer by their scripts. Without `facilitator` the test does that one's part. */
	async function begun(
		members: Record<string, readonly string[]>,
		facilitator?: readonly string[],
		/** What is done with its seats before it is on its way. */
		before?: (seats: Team["seats"]) => unknown,
	) {
		const channel: ChannelId = await t.makeChannel("teams", t.project);
		if (facilitator === undefined) t.quiet.add(channel);
		else await t.facilitator(facilitator);
		const parts: SendPart[] = [];
		for (const [name, answers] of Object.entries(members)) parts.push(t.at(await t.handle(name, answers), name), " ");
		const root = await t.called(
			channel,
			t.sam,
			startTeam(t.sam, { root: 0, parts: [...parts, "count them"] }),
			before === undefined
				? undefined
				: ({ act }) => ({
						act: (at, name, args) =>
							name === "go"
								? Effect.andThen(
										Effect.promise(async () => before((await t.teamOf(channel, at))!.seats)),
										act(at, name, args),
									)
								: act(at, name, args),
					}),
		);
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
			/** What the team said in the thread, with where in its session that is. */
			posts: () =>
				t.asServer(async (ctx) => {
					const { replies } = await ctx.get(ChannelStore, {});
					const { items } = await replies.of.page({ channel, root }, 100, ctx);
					return items
						.toReversed()
						.filter(({ author }) => author.kind === "agent")
						.map(({ kind, parts, answer }) => ({ kind, text: wordsOf(parts), entry: answer?.entry }));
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
	return { begun, runtime, gone, kill, entries, ofKind, gave, poke, inPage };
}
