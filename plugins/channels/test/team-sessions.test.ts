// Making a team's sessions on Pi's real server: what each seat has, that its maker keeps no rights of their own there, and
// what a server that ended in between leaves. No session's worker starts: nothing is sent to a seat yet. Nothing in the
// product starts a team, so the tests call it as the server will, in the sponsor's own call. Where each failure leaves a
// seat is team-starting.test.ts's.
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import {
	callerKeyOf,
	BACKGROUND_CONTEXT as context,
	type SessionId,
	ThingsList,
	until,
	withTicks,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { InstructionsKind } from "@earendil-works/pi-roam/v1/prompt";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, type SendPart, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, type PagePerson, person, refused, within } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { fromRoam } from "../../../shared/roam.ts";
import type { ChannelId, HandleId } from "../contract.ts";
import { FACILITATOR_BRIEF } from "../facilitator-brief.ts";
import { actOnTeam, ChannelStore } from "../store.ts";
import { TeamKeeper } from "../team-keeper.ts";
import { FACILITATOR } from "../team-rules.ts";
import { startTeam, straysOf, tryTeamAgain } from "../team-starting.ts";
import { HAND, type Teams, teams } from "./teams.ts";

type Person = PagePerson;

const r = await teams({ asleep: true });
after(() => r.close());
await r.facilitator([]);
const { sam, setDefaults, setRole, agentOf } = r;
const [builder, reviewer] = [
	await r.handle("builder", [], "You are Builder."),
	await r.handle("reviewer", [], "You are Reviewer."),
];
let channel: ChannelId;
beforeEach(async () => {
	channel = await r.makeChannel("teams", r.project);
});

const called = <A>(
	who: Person,
	effect: Parameters<typeof r.called<A>>[2],
	but?: Parameters<typeof r.called>[3],
	to = channel,
) => r.called(to, who, effect, but);
const parts = (words: string): SendPart[] => [r.at(reviewer, "?"), " ", r.at(builder, "?"), ` ${words}`];
const start = (words: string, who = sam, but?: (teams: Teams) => Partial<Teams>, requestId?: string) =>
	called(who, startTeam(who, { root: 0, parts: parts(words), requestId }), but);
const teamOf = (root: number, to = channel) => r.teamOf(to, root);
const seatsOf = async (root: number, to = channel) => {
	const { seats, events } = (await teamOf(root, to))!;
	return {
		seats: Object.fromEntries(seats.map(({ handleName, setup }) => [handleName, setup])),
		shows: events
			.filter(({ open }) => open)
			.map(({ about, seat, who }) => `${about} ${seats.find((each) => each.seat === seat)!.handleName} ${who}`)
			.toSorted(),
	};
};
const READY = { seats: { Facilitator: "ready", builder: "ready", reviewer: "ready" }, shows: [] };
const store = r.things;
/** The person's own roles: the project's by its name, any other by itself. */
const ownRoles = async (who: Person) =>
	(await (await store()).rolesOf({ kind: "person", person: who.person }, context)).map(({ at, role }) =>
		at === r.project ? `project ${role}` : role,
	);
/** What `who` may do with the session's agent. */
const ticks = (session: SessionId, who: Person) =>
	r.asServer(async (ctx) => {
		const access = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf(who) });
		return (await until(access.answer, (now) => now !== undefined, within("their ticks", ctx)))?.ticks ?? [];
	});
/** The words of the instructions a session has of its own. */
const instructionsIn = (session: SessionId) =>
	r.asServer(async (ctx) => {
		const at = { workspace: session as WorkspaceId, kind: InstructionsKind.name, from: "here" } as const;
		const { list } = await ctx.get(ThingsList, at);
		const { rows } = await until(list, (now) => now.rows.length > 0, within("the instructions", ctx));
		return Promise.all(
			rows.map(async ({ thing }) => {
				const its = { workspace: session as WorkspaceId, thing: thing as never };
				return (await ctx.get(InstructionsKind.contract, its)).text!.value;
			}),
		);
	});
/** The project's sessions whose name ends so. */
const sessions = async (words: string) =>
	(await (await store()).children(r.project, context)).filter(
		({ kind, name }) => kind === SessionWorkspace.name && name.endsWith(words),
	).length;

describe("a team an Editor starts", () => {
	it("has a session for each seat with its own instructions and model, no worker, and no rights left with who made them", async () => {
		const root = await start("fix the filter");
		assert.deepEqual(await seatsOf(root), READY);
		const { seats, team, works, wakes } = (await teamOf(root))!;
		assert.deepEqual(
			[team.startedBy.person, works.map(({ state }) => state), wakes.length],
			[sam.person, ["queued"], 1],
		);
		assert.equal(await sessions("fix the filter"), 3);
		for (const { session, conversation, instructions, model, handleName } of seats) {
			assert.deepEqual(await instructionsIn(session), [instructions]);
			await r.asServer(async (ctx) => {
				const agentThing = await agentOf(session);
				const agent = await ctx.get(AgentKind.contract, {
					workspace: session as WorkspaceId,
					thing: agentThing as never,
				});
				const its = withTicks(agent, "read")!;
				assert.deepEqual(await until(its.model, (now) => now !== null, within("the model", ctx)), model);
				assert.equal(await until(its.main, (now) => now !== null, within("the conversation", ctx)), conversation);
			});
			assert.equal(
				instructions,
				handleName === "Facilitator" ? FACILITATOR_BRIEF.text : `You are ${cap(handleName)}.`,
			);
		}
		assert.deepEqual(await r.server().workers(context), {});
		assert.deepEqual(await ownRoles(sam), ["project editor"]);
	});

	it("is out of their reach as their role in the project goes", async () => {
		const ann = await person(r.server(), { name: "Ann", in: [r.project] }, context);
		const root = await start("out of reach", ann);
		const { seats } = (await teamOf(root))!;
		const all = () => Promise.all(seats.map(({ session }) => ticks(session, ann)));
		assert.ok((await all()).every((its) => its.includes("send")));
		await setRole(ann, "viewer");
		assert.ok((await all()).every((its) => its.includes("read") && !its.includes("send")));
		await setRole(ann, "none");
		assert.deepEqual(await all(), [[], [], []]);
	});

	it("sent twice at once is one team", async () => {
		const both = await Promise.all([start("twice", sam, undefined, "r1"), start("twice", sam, undefined, "r1")]);
		assert.deepEqual([new Set(both).size, await sessions("twice")], [1, 3]);
	});
});

it("is refused with nothing stored to who may make no session, and for a handle or a model that isn't there", async () => {
	const pat = await person(r.server(), { name: "Pat", in: [r.project], role: "participant" }, context);
	await refused(start("no", pat), "forbidden", "mayNotStart");
	const model = { provider: "gone" as never, model: "x" as never, thinking: "off" } as const;
	const lost = await r.makeHandle("lost", r.project, { model });
	const withThat = (handle: HandleId, to = channel) =>
		called(sam, startTeam(sam, { root: 0, parts: [r.at(builder), r.at(handle), " no"] }), undefined, to);
	await refused(withThat(lost), "invalid", "modelGone");
	await (await store()).remove({ workspace: r.project, thing: lost }, context);
	await refused(withThat(lost), "invalid", "handleGone");
	const top = await r.makeChannel("everywhere", r.pi);
	await refused(withThat(reviewer, top), "invalid", "teamInGlobal");
	await setDefaults({ shared: false });
	await refused(start("no"), "invalid", "teamPrivate");
	// Changed just after that was looked at: nothing is ready that its sponsor can't write to.
	const root = await start("private", sam, ({ defaults }) => ({
		defaults: (place) => Effect.map(defaults(place), (its) => ({ ...its, shared: true })),
	}));
	assert.deepEqual((await seatsOf(root)).shows, [
		"not-ready Facilitator right-lost:send",
		"not-ready builder right-lost:send",
		"not-ready reviewer right-lost:send",
	]);
	await setDefaults({ shared: true });
	assert.deepEqual([root, await sessions("no")], [1, 0], "only that one is stored");
});

it("has a seat ready only with its own instructions, and only if its sponsor may have it ask people", async (t) => {
	t.mock.method(console, "error", () => {});
	const own = "Mine: be brief.";
	const root = await start("own", sam, () => ({
		instruct: (session) =>
			Effect.andThen(
				fromRoam(async (ctx) => {
					const things = await store();
					const input = { text: own };
					await things.make(
						{ kind: InstructionsKind.name, name: "Mine", workspace: session, input, by: HAND },
						ctx,
					);
				}),
				Effect.die("gone"),
			),
	}));
	assert.deepEqual((await seatsOf(root)).seats, { Facilitator: "made", builder: "made", reviewer: "made" });
	// Pi's word for a session they may only look at, though they may write to its agent.
	const asViewer = ({ lacks }: Teams) => ({
		lacks: (...[place, session]: Parameters<Teams["lacks"]>) =>
			Effect.andThen(
				Effect.promise(async () => {
					const party = { kind: "person", person: sam.person } as const;
					const things = await store();
					const rows = await things.rolesAt(session, context);
					assert.ok(!rows.some((row) => row.party.kind === "person" && row.party.person === sam.person));
					await things.setRole({ workspace: session, party, role: "viewer", source: HAND, by: HAND }, context);
					const thing = await agentOf(session);
					await things.setRole(
						{ workspace: session, thing, party, role: "participant", source: HAND, by: HAND },
						context,
					);
				}),
				lacks(place, session),
			),
	});
	await called(sam, tryTeamAgain(root, sam), asViewer);
	assert.deepEqual((await seatsOf(root)).shows, [
		"not-ready Facilitator right-lost:request",
		"not-ready builder right-lost:request",
		"not-ready reviewer right-lost:request",
	]);
	const { seats } = (await teamOf(root))!;
	const party = { kind: "person", person: sam.person } as const;
	for (const { session } of seats)
		for (const thing of [await agentOf(session), undefined])
			await (
				await store()
			).unsetRole({ workspace: session, party, ...(thing === undefined ? {} : { thing }) }, context);
	await called(sam, tryTeamAgain(root, sam));
	assert.deepEqual(await seatsOf(root), READY);
	for (const { session, instructions } of seats)
		assert.deepEqual((await instructionsIn(session)).toSorted(), [own, instructions].toSorted());
});

it("whose sponsor may make no more sessions halfway shows each seat, and goes on once they may", async () => {
	const ann = await person(r.server(), { name: "Ann", in: [r.project] }, context);
	const root = await start("halfway", ann, ({ makeSession }) => ({
		makeSession: (...args) =>
			Effect.tap(makeSession(...args), () => Effect.promise(() => setRole(ann, "participant"))),
	}));
	assert.deepEqual(await seatsOf(root), {
		seats: { Facilitator: "made", builder: "unmade", reviewer: "unmade" },
		shows: ["not-ready Facilitator right-lost:make", "not-ready builder refused", "not-ready reviewer refused"],
	});
	assert.deepEqual([await sessions("halfway"), await ownRoles(ann)], [1, ["project participant"]]);
	await setRole(ann, "editor");
	await refused(called(sam, tryTeamAgain(root, sam)), "forbidden", "notYoursToRetry");
	await called(ann, tryTeamAgain(root, ann));
	assert.deepEqual([await seatsOf(root), await sessions("halfway")], [READY, 3]);
	assert.deepEqual(await ownRoles(ann), ["project editor"]);
});

it("lists to its sponsor the sessions nobody wrote down, not those a thread knows by the same name", async (t) => {
	t.mock.method(console, "error", () => {});
	// Of the same name, but older than the team; and somebody else's.
	const make = (who: Person) =>
		r.as(who, async (ctx) => {
			const place = withTicks(await ctx.get(Workspace, { workspace: r.project }), "make")!;
			await place.makeWorkspace({ kind: SessionWorkspace.name, name: "builder: lost", input: {} }, ctx);
		});
	await make(sam);
	await new Promise((resolve) => setTimeout(resolve, 2));
	const root = await start("lost", sam, ({ makeSession }) => ({
		makeSession: (...args) => Effect.andThen(makeSession(...args), Effect.die("gone")),
	}));
	const other = await start("lost", sam, () => ({ giveBack: () => Effect.void }));
	const known = (await teamOf(other))!.seats.map(({ session }) => session);
	assert.deepEqual((await seatsOf(other)).seats, { Facilitator: "made", builder: "made", reviewer: "made" });
	await make(r.by);
	const strays = await called(sam, straysOf(root, sam));
	assert.deepEqual(strays.map(({ name }) => name).toSorted(), [
		"Facilitator: lost",
		"builder: lost",
		"reviewer: lost",
	]);
	assert.ok(strays.every(({ session }) => !known.includes(session)));
});

describe("a server that ends", () => {
	/** Where a call stopped for good, and what the next server shows of the facilitator. */
	const POINTS: Record<string, { but: (teams: Teams, stop: Stop) => Partial<Teams>; setup: string; shows: string }> = {
		"before a session": {
			but: ({ act }, stop) => ({ act: (root, act_, args) => (act_ === "making" ? stop : act(root, act_, args)) }),
			setup: "unmade",
			shows: "not-ready",
		},
		"as one is made": {
			but: (_teams, stop) => ({ makeSession: () => stop }),
			setup: "making",
			shows: "seat-uncertain",
		},
		"before it is linked": {
			but: ({ act }, stop) => ({ act: (root, act_, args) => (act_ === "linked" ? stop : act(root, act_, args)) }),
			setup: "making",
			shows: "seat-uncertain",
		},
		"once it is linked": { but: (_teams, stop) => ({ instruct: () => stop }), setup: "made", shows: "not-ready" },
		"before the rows go": { but: (_teams, stop) => ({ main: () => stop }), setup: "made", shows: "not-ready" },
		"between the rows": {
			but: ({ giveBack }, stop) => ({
				giveBack: (session, on) => (on === "session" ? stop : giveBack(session, on)),
			}),
			setup: "made",
			shows: "not-ready",
		},
		"after the rows": { but: (_teams, stop) => ({ isBare: () => stop }), setup: "made", shows: "not-ready" },
	};
	type Stop = Effect.Effect<never>;

	it("leaves at each step a seat that shows, and a try again takes the session there is; a seat whose session went is gone", async () => {
		const ann = await person(r.server(), { name: "Ann", in: [r.project] }, context);
		const at = new Map<string, number>();
		for (const [point, { but }] of Object.entries(POINTS)) {
			const reached = Promise.withResolvers<void>();
			const stop = Effect.andThen(
				Effect.sync(() => reached.resolve()),
				Effect.never,
			);
			const call = start(point, ann, (teams) => but(teams, stop));
			await Promise.race([reached.promise, call]);
			call.catch(() => {});
			at.set(point, at.size + 1);
		}
		const whole = await start("whole");
		const lost = ids.session("01900000-0000-7000-8000-000000000009");
		await r.asServer(async (ctx) => {
			// A session removed while no server ran: the next one finds a seat of it, and no session.
			const its = await ctx.get(ChannelStore, {});
			const thread = { channel, root: whole };
			await actOnTeam(its, thread, "retire", [builder, sam, true], ctx);
			await actOnTeam(its, thread, "making", [builder, null], ctx);
			await actOnTeam(its, thread, "linked", [builder, 2, lost], ctx);
			await actOnTeam(its, thread, "ready", [builder, "1"], ctx);
		});
		await r.restart();
		await r.asServer(async (ctx) => (await ctx.get(TeamKeeper, {})).boot({}, ctx));
		const gone = await seatsOf(whole);
		assert.deepEqual(
			gone.shows,
			["seat-gone builder"].map((each) => `${each} `),
		);

		for (const [point, { setup, shows }] of Object.entries(POINTS)) {
			const root = at.get(point)!;
			assert.deepEqual(
				await seatsOf(root),
				{
					seats: { Facilitator: setup, builder: "unmade", reviewer: "unmade" },
					shows: [
						`${shows} Facilitator interrupted`,
						"not-ready builder interrupted",
						"not-ready reviewer interrupted",
					].toSorted(),
				},
				point,
			);
			const had = await sessions(point);
			assert.equal(had, ["before a session", "as one is made"].includes(point) ? 0 : 1, point);
			await called(ann, tryTeamAgain(root, ann));
			if (setup !== "making") {
				assert.deepEqual([await seatsOf(root), await sessions(point)], [READY, 3], point);
				continue;
			}
			// The others are there; of this one it isn't known, so it isn't made in silence.
			assert.equal((await seatsOf(root)).seats["Facilitator"], "making");
			await refused(called(ann, tryTeamAgain(root, ann)), "invalid", "seatUncertain");
			const strays = await called(ann, straysOf(root, ann));
			assert.deepEqual(
				strays.map(({ name }) => name),
				had === 0 ? [] : [`Facilitator: ${point}`],
				point,
			);
			for (const { session } of strays)
				await r.as(ann, async (ctx) => {
					const place = withTicks(await ctx.get(Workspace, { workspace: r.project }), "move")!;
					await place.removeWorkspace({ workspace: session }, ctx);
				});
			await called(ann, tryTeamAgain(root, ann, [FACILITATOR]));
			assert.deepEqual([await seatsOf(root), await sessions(point)], [READY, 3], point);
		}
		assert.deepEqual(await ownRoles(ann), ["project editor"]);
		assert.deepEqual(await r.server().workers(context), {});
	});
});

const cap = (word: string) => `${word[0]!.toUpperCase()}${word.slice(1)}`;
