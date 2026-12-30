// Which sessions a person is told a channel started: only where they may read the channel, and no longer than that. A
// real server: whose rights reach where is Pi Roam's to say.
import assert from "node:assert/strict";
import { after, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	epochNow,
	type SessionId,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { ids, type PagePerson, person, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { type ChannelId, type Origin, Origins } from "../contract.ts";
import { follow, type Reach } from "../origins.ts";
import { actOnTeam, ChannelStore } from "../store.ts";
import { FACILITATOR, type Team } from "../team-rules.ts";
import { runs } from "./runs.ts";

const r = await runs();
after(() => r.close());
const things = await thingsStore(r.server().host, context);
const HAND = { kind: "manual" } as const;

/** A session in `project` that `channel` started. */
const started = async (channel: ChannelId, project: WorkspaceId): Promise<SessionId> => {
	const by = { kind: "person", person: r.by.person } as const;
	const make = { kind: SessionWorkspace.name, workspace: project, name: "go", input: {}, by };
	const session = (await things.makeWorkspace(make, context)) as SessionId;
	await r.asServer(async (ctx) => {
		const store = await ctx.get(ChannelStore, {});
		const startedBy = { person: r.by.person, name: r.by.name };
		const author = { kind: "person", ...startedBy } as const;
		const message = {
			channel,
			root: 0,
			author,
			kind: "said",
			parts: ["go"],
			audience: "everyone",
			answer: null,
		} as const;
		const beginning = { handle: "h", handleName: "builder", startedBy, cap: 1000 };
		const begun = await store.begin({ message: { ...message, parts: ["go"] }, beginning }, ctx);
		assert.equal(begun.kind, "begun");
		await store.link({ channel, root: begun.kind === "begun" ? begun.n : 0, session }, ctx);
	});
	return session;
};
const roleOf = (who: PagePerson, workspace: WorkspaceId, role: "viewer" | "participant") => ({
	workspace,
	party: { kind: "person", person: who.person } as const,
	role,
	source: HAND,
	by: HAND,
});
/** What `who` is told, while `steps` run. */
const told = (who: PagePerson, steps: (once: (wanted: readonly SessionId[]) => Promise<Origin[]>) => Promise<void>) =>
	r.as(who, async (ctx) => {
		const { list } = await ctx.get(Origins, {});
		await steps(async (wanted) => {
			const same = (now: readonly Origin[]) =>
				now.length === wanted.length && wanted.every((each) => now.some(({ session }) => session === each));
			return [...(await until(list, same, within(`${wanted.length} sessions`, ctx)))];
		});
	});

it("a person is told of the sessions whose channel they may read, and of no other, as their rights come and go", async () => {
	const other = await r.makeProject("Other");
	const [here, there, everywhere] = [
		await r.makeChannel("here", r.project),
		await r.makeChannel("there", other),
		await r.makeChannel("everywhere", r.pi),
	];
	const [ours, theirs, global] = [
		await started(here, r.project),
		await started(there, other),
		await started(everywhere, r.project),
	];
	await until(things.madePending, (pending) => pending.length === 0, within("the sessions made", context));
	const member = await person(r.server(), { name: "Mia", in: [r.project], role: "viewer" }, context);
	const guest = await person(r.server(), { name: "Gus" }, context);
	const nobody = await person(r.server(), { name: "Nora" }, context);
	await things.setRole(roleOf(guest, theirs, "participant"), context);
	await told(r.by, async (once) => {
		const [origin] = (await once([ours, theirs, global])).filter(({ session }) => session === ours);
		assert.deepEqual(origin, { session: ours, channel: here, root: 1 });
		// Moved out of the channel's reach, archived or removed, one is gone at once, with nothing else changing.
		const [moved, archived, removed] = [
			await started(here, r.project),
			await started(here, r.project),
			await started(here, r.project),
		];
		await until(things.madePending, (pending) => pending.length === 0, within("the sessions made", context));
		await once([ours, theirs, global, moved, archived, removed]);
		await things.moveWorkspace({ parent: r.project, workspace: moved, to: other }, context);
		await once([ours, theirs, global, archived, removed]);
		await things.setArchived({ parent: r.project, workspace: archived, archived: true }, context);
		await once([ours, theirs, global, removed]);
		await things.removeWorkspace({ workspace: removed }, context);
		await once([ours, theirs, global]);
		await things.removeWorkspace({ workspace: archived }, context);
	});
	await told(guest, async (once) => {
		await once([theirs]);
		// One more thread of a channel they can't read says nothing to them.
		const later = await started(here, r.project);
		await things.setRole(roleOf(guest, later, "participant"), context);
		await started(here, other);
		await once([theirs, later]);
		await things.unsetRole({ workspace: theirs, party: roleOf(guest, theirs, "viewer").party }, context);
		await once([later]);
	});
	await told(nobody, async (once) => assert.deepEqual(await once([]), []));
	await told(member, async (once) => {
		const now = await r.as(member, async (ctx) =>
			until(
				(await ctx.get(Origins, {})).list,
				(list) => list.some(({ session }) => session === global),
				within("them", ctx),
			),
		);
		assert.ok(now.some(({ session }) => session === ours) && now.every(({ channel }) => channel !== there));
		await things.setArchived({ parent: r.project, workspace: ours, archived: true }, context);
		await things.unsetRole({ workspace: r.project, party: roleOf(member, r.project, "viewer").party }, context);
		await once([]);
	});
});

it("a person is told of every session of a team by the same rules, and one that is removed leaves the team there", async () => {
	const channel = await r.makeChannel("team", r.project);
	const single = await started(channel, r.project);
	const by = { kind: "person", person: r.by.person } as const;
	const make = { kind: SessionWorkspace.name, workspace: r.project, name: "seat", input: {}, by };
	const [chair, member] = [
		(await things.makeWorkspace(make, context)) as SessionId,
		(await things.makeWorkspace(make, context)) as SessionId,
	];
	const thread = await r.asServer(async (ctx) => {
		const store = await ctx.get(ChannelStore, {});
		const startedBy = { person: r.by.person, name: r.by.name };
		const seat = {
			handle: "h",
			handleName: "h",
			instructions: "",
			briefVersion: 0,
			model: { provider: "", model: "", thinking: "" },
		};
		const begun = await store.beginTeam(
			{
				message: {
					channel,
					root: 0,
					author: { kind: "person", ...startedBy },
					kind: "said",
					parts: ["go"],
					audience: "everyone",
					answer: null,
				},
				beginning: {
					project: r.project,
					startedBy,
					deadline: epochNow(),
					boot: "",
					seats: [
						{ ...seat, seat: FACILITATOR, role: FACILITATOR },
						{ ...seat, seat: "h", role: "member" },
					],
					cap: 1000,
				},
			},
			ctx,
		);
		const at = { channel, root: begun.kind === "begun" ? begun.n : 0 };
		for (const [name, session] of [[FACILITATOR, chair] as const, ["h", member] as const]) {
			await actOnTeam(store, at, "making", [name, null], ctx);
			await actOnTeam(store, at, "linked", [name, 1, session], ctx);
		}
		return at;
	});
	await until(things.madePending, (pending) => pending.length === 0, within("the sessions made", context));
	const nobody = await person(r.server(), { name: "Noel" }, context);
	await told(nobody, async (once) => assert.deepEqual(await once([]), []));
	const viewer = await person(r.server(), { name: "Vic", in: [r.project], role: "viewer" }, context);
	await r.as(viewer, async (ctx) => {
		const { list } = await ctx.get(Origins, {});
		const has = (...wanted: SessionId[]) =>
			until(
				list,
				(now) =>
					[single, chair, member].every(
						(each) => now.some(({ session }) => session === each) === wanted.includes(each),
					),
				within(`${wanted.length} sessions`, ctx),
			);
		const now = await has(single, chair, member);
		assert.deepEqual(
			now.find(({ session }) => session === member),
			{ session: member, ...thread },
		);
		await things.removeWorkspace({ workspace: member }, context);
		await has(single, chair);
	});
	const look = async () =>
		(await r.asServer(async (ctx) => (await ctx.get(ChannelStore, {})).team(thread, ctx))) as Team;
	let team = await look();
	// The list knows it by the place it lay in, before the plugin is told that it was removed.
	for (const limit = Date.now() + 3000; team.seats.every(({ setup }) => setup !== "gone"); team = await look()) {
		assert.ok(Date.now() < limit, "timed out waiting for the seat to be gone");
		// Without a pause the server, which runs here too, gets no turn.
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	assert.deepEqual(Object.fromEntries(team.seats.map(({ seat, setup }) => [seat, setup])), {
		[FACILITATOR]: "made",
		h: "gone",
	});
});

it("a session that comes or goes is looked for only if a channel started it, and no other with it", async () => {
	const [shop, bank] = [ids.workspace("shop"), ids.workspace("bank")];
	const channel = "c" as ChannelId;
	const sessions = ["s1", "s2", "s3"].map((id) => ids.session(id));
	const [first, second] = sessions as [SessionId, SessionId];
	const lies = new Map<SessionId, WorkspaceId>(sessions.map((session) => [session, shop]));
	const looked: SessionId[] = [];
	const told: (readonly Origin[])[] = [];
	await Effect.runPromise(
		Effect.gen(function* () {
			const inShop = yield* Queue.unbounded<readonly WorkspaceId[]>();
			const settle = Effect.repeat(Effect.yieldNow, { times: 100 });
			const reach: Reach = {
				placeOf: (session) =>
					Effect.sync(() => {
						looked.push(session);
						return lies.get(session) ?? null;
					}),
				mayRead: () => Effect.succeed(false),
				readable: (at) => Stream.concat(Stream.make(at === shop ? [channel] : []), Stream.never),
				children: (at) => (at === shop ? Stream.fromQueue(inShop) : Stream.never),
			};
			const started = Stream.make(sessions.map((session) => ({ session, channel, root: 1 })));
			yield* Effect.forkChild(follow(Stream.concat(started, Stream.never), reach, (list) => told.push(list)));
			yield* settle;
			assert.deepEqual([looked.splice(0), told.at(-1)?.length], [sessions, 3]);
			const all: WorkspaceId[] = [...sessions];
			const often = told.length;
			// What is there, and two that somebody made by hand.
			yield* Queue.offerAll(inShop, [
				all,
				[...all, ids.workspace("x")],
				[...all, ids.workspace("x"), ids.workspace("y")],
			]);
			yield* settle;
			assert.deepEqual([looked, told.length], [[], often]);
			lies.set(first, bank);
			lies.delete(second);
			yield* Queue.offerAll(inShop, [all.slice(1), all.slice(2)]);
			yield* settle;
			assert.deepEqual(looked.splice(0), [first, second]);
			assert.deepEqual(
				told.at(-1)?.map(({ session }) => session),
				sessions.slice(2),
			);
			// Restored.
			lies.set(second, shop);
			yield* Queue.offer(inShop, all.slice(1));
			yield* settle;
			assert.deepEqual([looked, told.at(-1)?.length], [[second], 2]);
		}),
	);
});
