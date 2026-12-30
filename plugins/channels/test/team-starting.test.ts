// What starting a team refuses, and where each failure leaves a seat. In memory: the rules are the real ones, and the test
// says which call of Pi Roam's fails. That Pi does what these calls ask is team-sessions.test.ts's.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT,
	type EpochMs,
	forbidden,
	type PersonId,
	type SessionId,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { fromRoam, refusal, type RoamError, runRoam } from "../../../shared/roam.ts";
import { type Author, type ChannelId, HandleKind, HandleMention } from "../contract.ts";
import { FACILITATOR_BRIEF } from "../facilitator-brief.ts";
import { ChannelLog } from "../posting.ts";
import { Kickoff } from "../starting.ts";
import { TEAM_ACTS } from "../team-rows.ts";
import * as T from "../team-rules.ts";
import { startTeam, straysOf, TeamKickoff, tryTeamAgain } from "../team-starting.ts";

type Person = Extract<Author, { kind: "person" }>;
const ANN: Person = { kind: "person", person: "p1" as PersonId, name: "Ann" };
const BEN: Person = { kind: "person", person: "p2" as PersonId, name: "Ben" };
const PLACE = ids.workspace("w");
const handle = (id: string) => ids.thing(id, HandleKind);
const at = (id: string) => mentionPart(HandleMention, { workspace: PLACE, thing: handle(id) }, "old name");
const MODEL = { provider: ids.thing("p", HandleKind) as never, model: ids.model("m"), thinking: "off" } as const;
const GO = [at("h2"), " and ", at("h1"), " fix the filter"];
const [A, B] = [String(handle("h1")), String(handle("h2"))];
const NEVER = 0 as EpochMs;

/** A failure that is no refusal: a link that went, a server that stops. */
const broken = () => new Error("gone");

/** One channel's calls; `fails` throws what it has for a step, by the step's name or by `step seat`. */
function world({
	fails = {} as Record<string, () => unknown>,
	global = false,
	form = "folded" as "folded" | "link",
	model = MODEL as typeof MODEL | null,
	offered = (): boolean => true,
	shared = true,
	begins = 7 as number | "full" | "has-run" | "has-team" | "no-thread" | { sent: number },
	kept = false,
	lacks = null as string | null,
	main = "1" as string | null,
	boot = Effect.succeed("now") as TeamKickoff["Service"]["boot"],
} = {}) {
	const did: string[] = [];
	let team: T.Team | null = null;
	const seatOf = (session: SessionId) => team?.seats.find((seat) => seat.session === session)?.seat ?? "";
	const call = <A>(name: string, done: () => A): Effect.Effect<A, RoamError> =>
		fromRoam(async (ctx) => {
			await new Promise(setImmediate);
			ctx.abortSignal?.throwIfAborted();
			const failure = fails[name] ?? fails[name.split(" ")[0]!];
			const why = failure?.();
			if (why !== undefined) throw why;
			did.push(name);
			return done();
		});
	const settings = {
		kept,
		lacks,
		main,
		offered,
		shared,
		boot,
		there: true,
		again: "",
		said: GO as readonly SendPart[],
	};
	/** Every seat was ready: what is looked at then is the look before the team begins. */
	const isWhole = () => team!.seats.every(({ setup }) => setup === "ready");
	const teams = TeamKickoff.of({
		boot: Effect.suspend(() => settings.boot),
		channel: Effect.succeed({ isGlobal: global, form }),
		defaults: () => Effect.sync(() => ({ model, shared: settings.shared })),
		isOffered: () => Effect.sync(() => settings.offered()),
		begin: (message, { seats, startedBy, project, boot, deadline }) =>
			call("begin", () => {
				did.push(`says ${message.parts.map((part) => (typeof part === "string" ? part : part.label)).join("")}`);
				if (typeof begins !== "number") return begins;
				settings.said = [...message.parts];
				team = {
					now: 100 as EpochMs,
					team: {
						channel: "c" as ChannelId,
						root: 7,
						goal: 1,
						project,
						startedWith: 7,
						startedBy,
						startedAt: NEVER,
						goalAt: NEVER,
						deadline,
						wokenAt: NEVER,
						dispatch: "open",
						pausedBy: null,
						pausedWhy: "",
						pausedAt: NEVER,
						input: 7,
						outcome: "none",
						endedBy: null,
						endedAt: NEVER,
						answer: 0,
						finish: null,
						recheckedBy: boot,
						assigned: 0,
						turns: 0,
						reminders: 0,
					},
					seats: seats.map(T.newSeat),
					works: [],
					texts: [],
					wakes: [],
					questions: [],
					said: [],
					events: [],
				};
				return begins;
			}),
		team: () => Effect.sync(() => structuredClone(team)),
		act: (_root, act, args) =>
			call(`${act} ${String(args[0])}`, () => {
				const does = TEAM_ACTS[act] as (team: T.Team, ...args: readonly unknown[]) => never;
				return does(team!, ...args);
			}),
		makeSession: (_place, name) => call(`make ${name}`, () => `s-${did.length}` as SessionId),
		instruct: (session, name) =>
			call(`instruct ${seatOf(session)}`, () => {
				did.push(`as ${name}`);
			}),
		main: (session) => call(`main ${seatOf(session)}`, () => settings.main),
		giveBack: (session, on) =>
			call(`give-back-${on} ${seatOf(session)}`, () => {
				if (isWhole() && settings.again === "until given back") settings.again = "";
			}),
		isBare: () => Effect.sync(() => !settings.kept && !(isWhole() && settings.again !== "")),
		lacks: () => Effect.sync(() => settings.lacks),
		cap: 5,
		standing: () => Effect.succeed("starter"),
		stop: () => Effect.succeed(null),
		look: () => Effect.succeed({ boot: "now", away: [], lost: [], mains: {} }),
		reopen: () => Effect.succeed(""),
		follow: (root) => call(`follow ${root}`, () => {}),
		names: (sessions) =>
			Effect.sync(() =>
				sessions.filter(() => settings.there).map((session) => ({ session, name: "builder: left" })),
			),
		strays: (_place, names) => Effect.succeed(names.map((name) => ({ session: "s-lost" as SessionId, name }))),
	});
	const kickoff = {
		ready: (id: string) =>
			call(`ready ${id}`, () => ({
				handle: id,
				name: id === A ? "builder" : "reviewer",
				brief: { instructions: `You are ${id}.`, model: null },
				model: MODEL,
				cap: 5,
				place: PLACE,
				placeName: null,
			})),
		words: () => Effect.succeed(settings.said),
		isArchived: () => Effect.sync(() => fails["archived"] !== undefined),
	} as unknown as Kickoff["Service"];
	const log = ChannelLog.of({
		sent: (_by, request) => Effect.succeed(request?.requestId === "again" ? { root: 3, n: 4 } : null),
		add: () => Effect.die("add"),
		seen: () => call("seen", () => {}),
		publish: call("publish", () => {}),
	});
	const run = <A>(effect: Effect.Effect<A, RoamError, ChannelLog | Kickoff | TeamKickoff>, ctx = BACKGROUND_CONTEXT) =>
		runRoam(
			effect.pipe(
				Effect.provideService(TeamKickoff, teams),
				Effect.provideService(Kickoff, kickoff),
				Effect.provideService(ChannelLog, log),
			),
			ctx,
		);
	return {
		did,
		settings,
		fails,
		team: () => team!,
		start: (parts: Parameters<typeof startTeam>[1]["parts"] = GO, requestId?: string, ctx = BACKGROUND_CONTEXT) =>
			run(startTeam(ANN, { root: 0, parts, requestId }), ctx),
		again: (by: Author = ANN, anew: readonly string[] = []) => run(tryTeamAgain(7, by, anew)),
		strays: (by: Author = ANN) => run(straysOf(7, by)),
		seats: () => Object.fromEntries(team!.seats.map(({ seat, setup }) => [seat, setup])),
		shows: () => team!.events.filter(({ open }) => open).map(({ about, seat, who }) => `${about} ${seat} ${who}`),
		made: () => did.filter((each) => each.startsWith("make ")).length,
	};
}
const key = (wanted: string) => (error: unknown) => {
	const { details } = error as { readonly details?: { readonly message?: { readonly key?: string } } };
	assert.equal(details?.message?.key, wanted);
	return true;
};
const quiet = (t: { mock: { method(on: Console, name: "error", as: () => void): unknown } }) =>
	t.mock.method(console, "error", () => {});

describe("a start", () => {
	it("makes a session for each handle and the facilitator, whoever is named first, with what each had then", async () => {
		const w = world();
		assert.equal(await w.start(), 7);
		const { seats } = w.team();
		assert.deepEqual(
			seats.map(({ seat, role, handleName, instructions, briefVersion, conversation }) => ({
				seat,
				role,
				handleName,
				instructions,
				briefVersion,
				conversation,
			})),
			[
				{
					seat: T.FACILITATOR,
					role: T.FACILITATOR,
					handleName: "Facilitator",
					instructions: FACILITATOR_BRIEF.text,
					briefVersion: FACILITATOR_BRIEF.version,
					conversation: "1",
				},
				...[
					[A, "builder"],
					[B, "reviewer"],
				].map(([seat, handleName]) => ({
					seat,
					role: "member",
					handleName,
					instructions: `You are ${seat}.`,
					briefVersion: 0,
					conversation: "1",
				})),
			],
		);
		assert.ok(seats.every(({ model, setup }) => model?.model === MODEL.model && setup === "ready"));
		assert.deepEqual(w.did.slice(0, 6), [
			`ready ${A}`,
			`ready ${B}`,
			"begin",
			"says reviewer and builder fix the filter",
			"seen",
			"publish",
		]);
		assert.deepEqual(w.did.slice(6, 15), [
			"making facilitator",
			"make Facilitator: and fix the filter",
			"linked facilitator",
			"instruct facilitator",
			"as Facilitator",
			"main facilitator",
			"give-back-things facilitator",
			"give-back-session facilitator",
			"ready facilitator",
		]);
		assert.deepEqual(w.did.slice(-2), ["go @reviewer and @builder fix the filter", "follow 7"]);
		assert.deepEqual(
			w.team().wakes.map(({ work, state }) => [work, state]),
			[[1, "ready"]],
		);
		assert.deepEqual(
			w.team().works.map(({ seat }) => seat),
			[T.FACILITATOR],
		);
	});

	for (const [why, options, parts] of [
		["teamSize", {}, [at("h1"), " go"]],
		["teamSize", {}, [at("h1"), at("h1"), " go"]],
		["teamSize", {}, [at("h1"), at("h2"), at("h3"), at("h4"), " go"]],
		["nothingWritten", {}, [" "]],
		["tooLong", {}, [at("h1"), at("h2"), "x".repeat(40_000)]],
		["teamInGlobal", { global: true }, GO],
		["teamAnswersLink", { form: "link" }, GO],
		["teamPrivate", { shared: false }, GO],
		["teamNoModel", { model: null }, GO],
		["teamNoModel", { offered: () => false }, GO],
		["handleGone", { fails: { [`ready ${B}`]: () => keyed("handleGone") } }, GO],
	] as [string, Parameters<typeof world>[0], typeof GO][])
		it(`is refused with nothing stored: ${why} ${JSON.stringify(options)} ${parts.length}`, async () => {
			const w = world(options);
			await assert.rejects(w.start(parts), key(why));
			assert.ok(!w.did.includes("begin"));
		});

	for (const [begins, why] of [
		["full", "teamFull"],
		["has-run", "threadHasRun"],
		["has-team", "threadHasRun"],
		["no-thread", "threadGone"],
	] as const)
		it(`that the store refuses makes no session: ${begins}`, async () => {
			const w = world({ begins });
			await assert.rejects(w.start(), key(why));
			assert.equal(w.made(), 0);
		});

	it("sent again answers the first, before anything can refuse it, also where both came at once", async () => {
		const w = world({ global: true });
		assert.equal(await w.start(GO, "again"), 4);
		assert.deepEqual(w.did, []);
		const both = world({ begins: { sent: 5 } });
		assert.deepEqual([await both.start(GO, "new"), both.made()], [5, 0]);
	});

	it("goes to its end when its caller goes away", async () => {
		const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
		const w = world({ fails: { "main facilitator": () => cancel(new Error("gone")) } });
		await w.start(GO, undefined, context).catch(() => {});
		assert.deepEqual(w.seats(), { [T.FACILITATOR]: "ready", [A]: "ready", [B]: "ready" });
	});
});

const keyed = (its: string) => refusal(its, { message: { key: its } as never }).cause;

describe("a seat whose making fails", () => {
	const title = "make builder: and fix the filter";
	for (const [step, failure, setup, shows, sessions] of [
		[title, () => forbidden("no Make"), "unmade", "not-ready", "refused"],
		[title, broken, "making", "seat-uncertain", "interrupted"],
		[`linked ${A}`, broken, "making", "seat-uncertain", "interrupted"],
		[`instruct ${A}`, () => forbidden("no Make"), "made", "not-ready", "refused"],
		[`instruct ${A}`, broken, "made", "not-ready", "interrupted"],
		[`main ${A}`, broken, "made", "not-ready", "interrupted"],
		[`give-back-things ${A}`, () => forbidden("no Share"), "made", "not-ready", "refused"],
		[`give-back-session ${A}`, broken, "made", "not-ready", "interrupted"],
		[`ready ${A} `, broken, "made", "not-ready", "interrupted"],
	] as [string, () => unknown, string, string, string][])
		it(`at “${step}” shows as ${shows} ${sessions}, the others go on, and a try again takes what is there`, async (t) => {
			quiet(t);
			// The act that has it ready goes by the same name as the check of its handle, before there is a team.
			let there = false;
			const its = step.startsWith("ready ") ? `ready ${A}` : step;
			const once = () => (step.startsWith("ready ") && !there ? ((there = true), undefined) : failure());
			const w = world({ fails: { [its]: once } });
			assert.equal(await w.start(), 7, "the message stands");
			assert.deepEqual(w.seats(), { [T.FACILITATOR]: "ready", [A]: setup, [B]: "ready" });
			assert.deepEqual(w.shows(), [`${shows} ${A} ${sessions}`]);
			delete w.fails[its];
			const had = w.made();
			const session = w.team().seats[1]!.session;
			if (setup === "making") {
				await assert.rejects(w.again(), key("seatUncertain"));
				assert.equal(w.made(), had, "none is made in silence");
				assert.deepEqual(await w.strays(), [{ session: "s-lost", name: "builder: and fix the filter" }]);
				await w.again(ANN, [A]);
				assert.deepEqual(
					w
						.team()
						.events.filter(({ about }) => about === "made-anew")
						.map(({ by }) => by?.person),
					["p1"],
				);
			} else await w.again();
			assert.equal(w.made() - had, setup === "made" ? 0 : 1);
			assert.deepEqual([w.team().seats[1]!.setup, w.shows()], ["ready", []]);
			if (setup === "made") assert.equal(w.team().seats[1]!.session, session);
		});

	for (const [why, options] of [
		["rights-kept", { kept: true }],
		["right-lost:send", { lacks: "send" }],
		["no-main-conversation", { main: null }],
		["archived", { fails: { archived: () => undefined } }],
	] as [string, Parameters<typeof world>[0]][])
		it(`isn't ready: ${why}`, async () => {
			const w = world(options);
			await w.start();
			assert.deepEqual(w.seats(), { [T.FACILITATOR]: "made", [A]: "made", [B]: "made" });
			assert.deepEqual(
				w.shows().map((each) => each.split(" ").at(-1)),
				[why, why, why],
			);
			assert.ok(!w.did.includes("ready facilitator"));
		});
});

describe("trying again", () => {
	const unready = async (options: Parameters<typeof world>[0] = {}) => {
		const w = world({ ...options, lacks: "send" });
		await w.start();
		w.settings.lacks = null;
		return w;
	};

	it("is for who started it alone, and so is the list of sessions that may be its", async () => {
		const w = await unready();
		const did = w.did.length;
		for (const by of [BEN, { kind: "agent", session: "s" as SessionId, handle: "" }] as const) {
			await assert.rejects(w.again(by), key("notYoursToRetry"));
			await assert.rejects(w.strays(by), key("notYoursToRetry"));
		}
		assert.equal(w.did.length, did);
		await w.again();
		assert.deepEqual(w.shows(), []);
	});

	it("waits for what the server finds as it starts: until then nobody knows who is at it", async () => {
		const w = await unready();
		const found = Promise.withResolvers<string>();
		w.settings.boot = Effect.promise(() => found.promise);
		const did = w.did.length;
		const again = w.again();
		await new Promise(setImmediate);
		assert.equal(w.did.length, did);
		T.cancel(w.team(), ANN);
		found.resolve("later");
		await assert.rejects(again, key("teamOver"));
	});

	it("begins only once its sponsor has no rights of their own again on a seat, and takes them where it can", async () => {
		const w = world();
		w.settings.again = "for good";
		await w.start();
		assert.deepEqual([w.shows(), w.team().works], [["rights-kept facilitator "], []]);
		w.settings.again = "until given back";
		await w.again();
		assert.deepEqual([w.shows(), w.team().works.length], [[], 1]);
		await assert.rejects(w.again(), key("alreadyStarted"));
	});

	it("lists a session nobody waited for until it is gone", async () => {
		const w = world();
		await w.start();
		T.linked(w.team(), A, 1, "s-late" as SessionId);
		assert.deepEqual(await w.strays(), [{ session: "s-late", name: "builder: left" }]);
		w.settings.there = false;
		assert.deepEqual([await w.strays(), w.shows()], [[], []]);
	});

	it("by two at once goes on with each seat once", async () => {
		const w = await unready();
		const before = w.did.filter((each) => each.startsWith("instruct")).length;
		await Promise.all([w.again(), w.again()]);
		assert.equal(w.did.filter((each) => each.startsWith("instruct")).length, before + 3);
	});

	it("is refused where nothing is left to do, the team is over, or a model or the channel's answers have changed", async (t) => {
		quiet(t);
		const whole = world();
		await whole.start();
		await assert.rejects(whole.again(), key("alreadyStarted"));
		T.cancel(whole.team(), ANN);
		await assert.rejects(whole.again(), key("teamOver"));
		const w = world({ fails: { make: () => forbidden("no Make") } });
		await w.start();
		delete w.fails["make"];
		w.settings.offered = () => false;
		await assert.rejects(w.again(), key("modelGone"));
		w.settings.shared = false;
		await assert.rejects(w.again(), key("teamPrivate"));
		assert.deepEqual([w.made(), w.seats()[A]], [0, "unmade"]);
	});
});
