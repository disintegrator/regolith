// What the tests of teams on Pi's real server start from: a project with an Editor whose teams these are, and what the
// server will do for them once something may start a team. Nothing in the product does yet, so a test calls it as the
// server will, in the sponsor's own call.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import {
	callerKeyOf,
	BACKGROUND_CONTEXT as context,
	type Context,
	type Ctx,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	type ThingId,
	ThingsList,
	until,
	withTicks,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { ids, type PagePerson, person, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { type RoamError, runRoam } from "../../../shared/roam.ts";
import { ChannelRow } from "../channel-row.ts";
import { channelLog } from "../channel-log.ts";
import type { ChannelId } from "../contract.ts";
import { kickoff } from "../kickoff.ts";
import { ChannelLog } from "../posting.ts";
import { Kickoff } from "../starting.ts";
import { actOnTeam, ChannelStore, type WakeReady } from "../store.ts";
import { TeamKeeper } from "../team-keeper.ts";
import { teamKickoff } from "../team-kickoff.ts";
import { type Proof, SeatDesk } from "../team-own.ts";
import type { ActArgs, TeamActs } from "../team-rows.ts";
import { FACILITATOR, type Team } from "../team-rules.ts";
import { TeamKickoff } from "../team-starting.ts";
import { NOT_NEEDED, REPOSITORY, runs } from "./runs.ts";

export type Teams = TeamKickoff["Service"];
export const HAND = { kind: "manual" } as const;

/** Changes the copy of the plugin the servers here load: a test's own hold, where the product has none. */
async function patched(file: string, from: string, to: string) {
	const path = join(REPOSITORY, "plugins/channels", file);
	const code = await readFile(path, "utf8");
	assert.equal(code.split(from).length, 2, `${file} has changed: ${from}`);
	await writeFile(
		path,
		code.replace(from, () => to),
	);
}

const holds = await mkdtemp(join(tmpdir(), "channels-holds-"));
after(() => rm(holds, { recursive: true, force: true }));
const WAIT = `let mySession = "";
const waits = async (at: string) => {
	for (const its = ${JSON.stringify(holds)} + "/" + at; existsSync(its); await new Promise((go) => setTimeout(go, 5)))
		if (!existsSync(its + ".reached")) writeFileSync(its + ".reached", "");
};
`;
const WAKE_GOES = "turns.withPermit(delivered(wake))";
const SECOND_LOOK = "				// Once more, right before its words leave: also for a brief that was given before.\n";
/** Whether a wake stays where it is, for good. */
type Asleep = (wake: WakeReady) => Promise<boolean>;
await patched(
	"team-keeper.ts",
	WAKE_GOES,
	`Effect.flatMap(
		Effect.promise(async () => (globalThis as any)[Symbol.for("asleep")](wake)),
		(asleep) => (asleep ? Effect.never : ${WAKE_GOES}),
	)`,
);
await patched(
	"team-desk.ts",
	SECOND_LOOK,
	`${SECOND_LOOK}				yield* Effect.promise(() => waits("claimed-" + session));\n`,
);
for (const file of ["team-worker.ts", "team-desk.ts"])
	await patched(
		file,
		file === "team-worker.ts"
			? 'import * as Stream from "effect/Stream";\n'
			: 'import * as Effect from "effect/Effect";\n',
		`import { existsSync, writeFileSync } from "node:fs";
import * as ${file === "team-worker.ts" ? 'Stream from "effect/Stream"' : 'Effect from "effect/Effect"'};
${WAIT}`,
	);
await patched(
	"team-worker.ts",
	"			role = now;\n",
	'			await waits("install-" + session);\n			role = now;\n',
);
await patched(
	"team-worker.ts",
	"						await awaitWithContext(known.promise",
	'						await waits("asking-" + session);\n						await awaitWithContext(known.promise',
);
// These two know no session by themselves.
await patched(
	"team-worker.ts",
	"		const { session } = self.registry(WorkerRuntime).value;\n",
	"		const { session } = self.registry(WorkerRuntime).value;\n		mySession = session;\n",
);
await patched(
	"team-worker.ts",
	"return answered(await desk((seat, ctx) => seat.finish(",
	'await waits("marked-" + mySession); return answered(await desk((seat, ctx) => seat.finish(',
);
await patched(
	"team-worker.ts",
	"					({ state } = await desk((seat, ctx) => seat.answered(end, ctx), context));\n",
	`					await waits("reporting-" + mySession);
					({ state } = await desk((seat, ctx) => seat.answered(end, ctx), context));
					await waits("reported-" + mySession);
`,
);
await patched(
	"team-desk.ts",
	'							return yield* published(does("answered", proof, { ...its, post }));\n',
	`							const done = yield* published(does("answered", proof, { ...its, post }));
							yield* Effect.promise(() => waits("posted-" + session));
							return done;
`,
);
await patched(
	"team-desk.ts",
	'run(does("submit", proof, its), ctx)',
	'run(Effect.tap(does("submit", proof, its), () => Effect.promise(() => waits("submitted-" + session))), ctx)',
);
await patched("team-worker.ts", "Schedule.spaced(AGAIN_MS[0]!)", "Schedule.spaced(10)");
await patched(
	"team-desk.ts",
	"				tell: (seen, ctx) =>\n					run(\n						Effect.gen(function* () {\n",
	`				tell: (seen, ctx) =>
					run(
						Effect.gen(function* () {
							yield* Effect.sync(() => (globalThis as any)[Symbol.for("telling")]?.(session));
`,
);
await patched("worker.ts", "	serveTeamWorker(host);\n", "	serveTeamWorker(host);\n	serveProbe(host);\n");
await patched(
	"worker.ts",
	'import { serveTeamWorker } from "./team-worker.ts";\n',
	'import { serveTeamWorker } from "./team-worker.ts";\nimport { serveProbe } from "./test/seat-probe.ts";\n',
);

/** Holds whoever comes to `at` of `session` until it is opened. */
export type At = "install" | "asking" | "claimed" | "submitted" | "marked" | "reporting" | "posted" | "reported";
export async function hold(at: At, session: SessionId) {
	const its = join(holds, `${at}-${session}`);
	await writeFile(its, "");
	return {
		reached: () => soon(`someone at ${at}`, async () => existsSync(`${its}.reached`)),
		open: async () => {
			await rm(its, { force: true });
			await rm(`${its}.reached`, { force: true });
		},
	};
}

/** Lets everybody go on who is held. */
export const letGo = async () => {
	for (const each of await readdir(holds)) await rm(join(holds, each), { force: true });
};

/** Waits until `look` answers something, asking again: for what has no live value. */
export async function soon<T>(what: string, look: () => Promise<T | undefined | false>): Promise<T> {
	for (const limit = Date.now() + 4000; ;) {
		const found = await look();
		if (found !== undefined && found !== false) return found;
		assert.ok(Date.now() < limit, `timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** `asleep`: no wake goes out, so that no session's worker starts. */
export async function teams({
	asleep = false,
	idleMs = 60_000,
	leaveOut = NOT_NEEDED,
	plugins = [] as string[],
	models = undefined as string | undefined,
} = {}) {
	const quiet = new Set<ChannelId>();
	const isAsleep: Asleep = async (wake) => {
		if (asleep) return true;
		if (!quiet.has(wake.channel)) return false;
		return (await teamOf(wake.channel, wake.root))?.works.find(({ n }) => n === wake.work)?.seat === FACILITATOR;
	};
	Object.assign(globalThis, { [Symbol.for("asleep")]: isAsleep });
	const r = await runs({ leaveOut, idleMs, plugins, models });
	const setDefaults = (fields: { model?: ModelChoice; shared?: boolean }) =>
		r.asServer(async (ctx) => {
			// The project was made with its own.
			const at = { workspace: r.project, kind: SessionDefaultsKind.name, from: "here" } as const;
			const { list } = await ctx.get(ThingsList, at);
			const { rows } = await until(list, (now) => now.rows.length > 0, within("the defaults", ctx));
			const its = { workspace: r.project, thing: rows[0]!.thing as never };
			await withTicks(await ctx.get(SessionDefaultsKind.contract, its), "edit")!.setFields(fields, ctx);
		});
	/** Has the next facilitators answer with `answers` in turn. */
	const facilitator = async (answers: readonly string[]) => {
		const provider = await r.makeModels(r.project, answers);
		await setDefaults({ model: { provider, model: ids.model("faux-1"), thinking: "off" } });
	};
	/** Runs `effect` in `who`'s own call to `channel`, with the calls it makes of Pi's changed as `but` says. */
	const called = <A>(
		channel: ChannelId,
		who: PagePerson,
		effect: Effect.Effect<A, RoamError, ChannelLog | Kickoff | TeamKickoff>,
		but: (teams: Teams) => Partial<Teams> = () => ({}),
	): Promise<A> =>
		r.asServer(async (server) => {
			const [things, store, row, keeper] = [
				await server.get(Things, {}),
				await server.get(ChannelStore, {}),
				await server.get(ChannelRow, {}),
				await server.get(TeamKeeper, {}),
			];
			// As a method's own call has it: on the server, by whoever calls.
			const own = async (ctx: Ctx<PiRoamPrincipal>) => {
				const at = {
					workspace: r.project,
					channel,
					host: r.server().host,
					things,
					store,
					settings: () => ({ answers: "", cap: 99 }) as const,
				};
				const its = teamKickoff(at, keeper, ctx, who);
				return runRoam(
					effect.pipe(
						Effect.provideService(TeamKickoff, { ...its, ...but(its) }),
						Effect.provideService(Kickoff, kickoff(at, ctx)),
						Effect.provideServiceEffect(
							ChannelLog,
							channelLog({ workspace: r.project, channel, store, row }, ctx),
						),
					),
					ctx,
				);
			};
			return r.server().host.root(own, context, { principal: who });
		});
	const teamOf = (channel: ChannelId, root: number) =>
		r.asServer(async (ctx) => (await ctx.get(ChannelStore, {})).team({ channel, root }, ctx)) as Promise<Team | null>;
	const things = () => thingsStore(r.server().host, context);
	const agentOf = (session: SessionId) =>
		r.asServer(async (ctx) => {
			const access = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "server" }) });
			return (await until(access.answer, (now) => now != null, within("the agent", ctx)))!.agentThing as ThingId;
		});
	return {
		...r,
		/** An Editor of the project, not Pi's owner. */
		sam: await person(r.server(), { name: "Sam", in: [r.project] }, context),
		someone: (name: string, role: "editor" | "participant" | "viewer" = "editor") =>
			person(r.server(), { name, in: [r.project], role }, context),
		setDefaults,
		facilitator,
		called,
		things,
		agentOf,
		/** The agent of `session` as the server holds it, for `what`. */
		agent: async <A>(
			session: SessionId,
			what: (agent: Reference<typeof AgentKind.contract>, ctx: Ctx<PiRoamPrincipal>) => Promise<A>,
		) => {
			const thing = (await agentOf(session)) as never;
			return r.asServer(async (ctx) =>
				what(await ctx.get(AgentKind.contract, { workspace: session as WorkspaceId, thing }), ctx),
			);
		},
		setRole: async (who: PagePerson, role: "editor" | "participant" | "viewer" | "none") =>
			(await things()).setRole(
				{ workspace: r.project, party: { kind: "person", person: who.person }, role, source: HAND, by: HAND },
				context,
			),
		teamOf,
		/** Has no facilitator in `channel` be woken: the test does its part. */
		quiet,
		act: <A extends keyof TeamActs>(channel: ChannelId, root: number, act: A, args: ActArgs<A>) =>
			r.asServer(async (ctx) => actOnTeam(await ctx.get(ChannelStore, {}), { channel, root }, act, args, ctx)),
		/** Over the link of `session`'s own worker: what the worker's code would say. */
		desk: <T>(
			whose: SessionId,
			call: (desk: Reference<typeof SeatDesk>, ctx: Context) => Promise<T>,
			link: SessionId = whose,
		) =>
			r.as({ kind: "worker", session: link }, async (ctx) => call(await ctx.get(SeatDesk, { session: whose }), ctx)),
		restart: async () => {
			await r.restart();
			return r.asServer(async (ctx) => (await ctx.get(TeamKeeper, {})).boot({}, ctx));
		},
	};
}

/** A proof as an honest worker would give it of a run that was given `works`' first wakes. */
export const proof = (works: readonly number[] = [], more: Partial<Proof> = {}): Proof => ({
	conversation: "1",
	stops: 0,
	heard: [],
	upTo: 0,
	wakes: works.map((work) => ({ goal: 1, work, attempt: 1 })),
	...more,
});
