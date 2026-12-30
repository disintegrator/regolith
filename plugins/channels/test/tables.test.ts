// What the plugin keeps, before the code that uses all of it: every table opens, keeps a row of each shape its schemas
// allow as it was written, and loses all of a channel with it. An owner of the test's own opens the tables, since the
// plugin's store has no writes yet for most of them.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	arr,
	BACKGROUND_CONTEXT as context,
	defineFacet,
	type EpochMs,
	method,
	type PutRowOf,
	type ColumnsOf,
	obj,
	query,
	type SessionId,
	str,
	unknown,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { type ChannelId, HandleKind } from "../contract.ts";
import { serveHandles } from "../handles.ts";
import { channelsPlugin } from "../plugin.ts";
import { clearChannel, openTables } from "../store.ts";
import { actOn } from "../team-rows.ts";
import { Actions, Facts, Messages, Outbox, Runs } from "../tables.ts";
import {
	MissingChecks,
	Sends,
	TeamCards,
	TeamEvents,
	TeamQuestions,
	TeamSaid,
	Teams,
	TeamSeats,
	TeamTexts,
	TeamWakes,
	TeamWorks,
} from "../team-tables.ts";

const TestOwner = channelsPlugin.local("test-owner", {
	version: 1,
	params: {},
	members: {
		write: method(unknown()),
		read: method(obj({}), unknown()),
		clear: method(obj({ channel: unknown() })),
		act: method(obj({ name: str(), args: arr(unknown()) })),
	},
});

type Row<D> = PutRowOf<ColumnsOf<D>>;
type Rows = {
	messages: Row<typeof Messages>[];
	actions: Row<typeof Actions>[];
	runs: Row<typeof Runs>[];
	outbox: Row<typeof Outbox>[];
	facts: Row<typeof Facts>[];
	teams: Row<typeof Teams>[];
	teamSeats: Row<typeof TeamSeats>[];
	teamWorks: Row<typeof TeamWorks>[];
	teamTexts: Row<typeof TeamTexts>[];
	teamWakes: Row<typeof TeamWakes>[];
	teamEvents: Row<typeof TeamEvents>[];
	teamQuestions: Row<typeof TeamQuestions>[];
	teamSaid: Row<typeof TeamSaid>[];
	teamCards: Row<typeof TeamCards>[];
	missingChecks: Row<typeof MissingChecks>[];
	sends: Row<typeof Sends>[];
};

const testServer = defineFacet((host) => {
	serveHandles(host);
	host.serve(TestOwner, (_params, self) => {
		const tables = openTables(self);
		return {
			write: (rows, ctx) =>
				self.tx(async (tx) => {
					const all = rows as Rows;
					for (const row of all.messages) tx.put(tables.messages, row);
					for (const row of all.actions) tx.put(tables.actions, row);
					for (const row of all.runs) tx.put(tables.runs, row);
					for (const row of all.outbox) tx.put(tables.outbox, row);
					for (const row of all.facts) tx.put(tables.facts, row);
					for (const row of all.teams) tx.put(tables.teams, row);
					for (const row of all.teamSeats) tx.put(tables.teamSeats, row);
					for (const row of all.teamWorks) tx.put(tables.teamWorks, row);
					for (const row of all.teamTexts) tx.put(tables.teamTexts, row);
					for (const row of all.teamWakes) tx.put(tables.teamWakes, row);
					for (const row of all.teamEvents) tx.put(tables.teamEvents, row);
					for (const row of all.teamQuestions) tx.put(tables.teamQuestions, row);
					for (const row of all.teamSaid) tx.put(tables.teamSaid, row);
					for (const row of all.teamCards) tx.put(tables.teamCards, row);
					for (const row of all.missingChecks) tx.put(tables.missingChecks, row);
					for (const row of all.sends) tx.put(tables.sends, row);
					return null;
				}, ctx),
			read: async (_args, ctx) => ({
				messages: (await tables.messages.page(query(Messages), 100, ctx)).items,
				actions: (await tables.actions.page(query(Actions), 100, ctx)).items,
				runs: (await tables.runs.page(query(Runs), 100, ctx)).items,
				outbox: (await tables.outbox.page(query(Outbox), 100, ctx)).items,
				facts: (await tables.facts.page(query(Facts), 100, ctx)).items,
				teams: (await tables.teams.page(query(Teams), 100, ctx)).items,
				teamSeats: (await tables.teamSeats.page(query(TeamSeats), 100, ctx)).items,
				teamWorks: (await tables.teamWorks.page(query(TeamWorks), 100, ctx)).items,
				teamTexts: (await tables.teamTexts.page(query(TeamTexts), 100, ctx)).items,
				teamWakes: (await tables.teamWakes.page(query(TeamWakes), 100, ctx)).items,
				teamEvents: (await tables.teamEvents.page(query(TeamEvents), 100, ctx)).items,
				teamQuestions: (await tables.teamQuestions.page(query(TeamQuestions), 100, ctx)).items,
				teamSaid: (await tables.teamSaid.page(query(TeamSaid), 100, ctx)).items,
				teamCards: (await tables.teamCards.page(query(TeamCards), 100, ctx)).items,
				missingChecks: (await tables.missingChecks.page(query(MissingChecks), 100, ctx)).items,
				sends: (await tables.sends.page(query(Sends), 100, ctx)).items,
			}),
			act: ({ name, args }, ctx) =>
				self.tx(async (tx) => {
					await actOn(tx, tables, { channel: "c1" as ChannelId, root: 1 }, name, args);
					return null;
				}, ctx),
			clear: ({ channel }, ctx) => self.tx((tx) => clearChannel(tx, tables, channel as ChannelId), ctx),
		};
	});
});

let k: KindServer<typeof HandleKind>;
beforeEach(async () => {
	const root = fileURLToPath(new URL("../", import.meta.url));
	k = await kindServer({ name: channelsPlugin.name, root, server: testServer }, HandleKind, context);
});
afterEach(() => k.close());

const write = (rows: Rows) => k.host.root(async (ctx) => (await ctx.get(TestOwner, {})).write(rows, ctx), context);
const read = () => k.host.root(async (ctx) => (await (await ctx.get(TestOwner, {})).read({}, ctx)) as Rows, context);

const NONE = 0 as EpochMs;
const AT = 1_798_569_000_000 as EpochMs;
const ANN = { person: "p1", name: "Ann" };

/** A row of each table for `channel`, whose run is in `session`; and one for each case a structured column has. */
function rowsOf(channel: ChannelId, session: SessionId): Rows {
	const said = {
		channel,
		n: 1,
		root: 0,
		author: { kind: "person" as const, ...ANN },
		kind: "said",
		parts: ["Hi ", { kind: "mention" as const, type: "a.b", subject: { deep: [1, null] }, label: "builder" }],
		audience: "everyone",
		at: AT,
		editedAt: NONE,
		deletedAt: NONE,
		answer: null,
		replies: 2,
	};
	const action = {
		channel,
		n: 2,
		id: "a",
		root: 1,
		label: "Ship it",
		text: "Ship it now.",
		handle: "",
		handleName: "",
		state: "open",
		usedBy: null,
		usedAt: NONE,
	};
	const thread = { channel, root: 1 };
	return {
		messages: [
			said,
			{
				...said,
				n: 2,
				root: 1,
				author: { kind: "agent", session, handle: "builder" },
				kind: "answer",
				parts: [],
				audience: "details",
				answer: { session, conversation: "1", entry: 46 },
				replies: 0,
			},
			{ ...said, n: 3, root: 1, author: { kind: "plugin" }, kind: "notice", audience: "agents", replies: 0 },
		],
		actions: [
			action,
			{ ...action, id: "b", handle: "h1", handleName: "tester", state: "used", usedBy: ANN, usedAt: AT },
		],
		runs: [
			{
				channel,
				root: 1,
				session,
				handle: "h1",
				handleName: "builder",
				startedWith: 1,
				startedBy: ANN,
				startedAt: AT,
				standing: "needs-you",
				reason: "",
				since: AT,
				asked: 1,
				posted: 46,
				settledUpTo: 47,
				heardUpTo: 1,
				declared: { running: "dev server", waitingFor: "" },
				offered: [{ label: "Test", text: "Test it.", handle: "h2", handleName: "tester" }],
			},
		],
		outbox: [{ channel, n: 3, session, author: ANN, whenBusy: "steer", state: "waiting", tries: 1, error: "" }],
		facts: [
			{
				session,
				active: true,
				wakeAt: AT,
				open: [{ request: "r1", type: "pi.things.question" }],
				at: AT,
				incarnation: "i1",
				told: 3,
			},
		],
		teams: [
			{
				...thread,
				goal: 2,
				project: "w1" as WorkspaceId,
				startedWith: 1,
				startedBy: ANN,
				startedAt: AT,
				goalAt: AT,
				deadline: AT,
				wokenAt: AT,
				dispatch: "paused",
				pausedBy: ANN,
				pausedWhy: "",
				pausedAt: AT,
				input: 3,
				outcome: "partial",
				endedBy: null,
				endedAt: AT,
				answer: 2,
				finish: { generation: 1, first: 9, input: 3, outcome: "partial", state: "posted", at: AT },
				recheckedBy: "b1",
				assigned: 2,
				turns: 1,
				reminders: 1,
			},
		],
		teamSeats: [
			{
				...thread,
				seat: "h1",
				generation: 1,
				role: "member",
				handle: "h1",
				handleName: "builder",
				instructions: "You are Builder.",
				briefVersion: 0,
				model: { provider: "p", model: "m", thinking: "off" },
				session,
				conversation: "1",
				setup: "ready",
				retired: false,
				readyOn: "i1",
				heardUpTo: 4,
				stops: 1,
				now: "idle",
				toldAt: AT,
				toldTo: "b1",
			},
		],
		teamWorks: [
			{
				...thread,
				goal: 2,
				n: 1,
				seat: "h1",
				generation: 1,
				attempt: 2,
				state: "submitted",
				purpose: "Check the contrast",
				batch: 1,
				check: "contrast",
				required: true,
				writes: true,
				inputs: [1, 2],
				input: 3,
				version: "v",
				authors: [ANN],
				releasedAt: AT,
				claimedAt: AT,
				endedAt: AT,
				remindedAt: AT,
			},
		],
		teamTexts: [{ ...thread, goal: 2, n: 1, brief: "Look closely.", result: "Nine of nine." }],
		teamWakes: [{ ...thread, goal: 2, work: 1, attempt: 2, state: "sent", at: AT }],
		teamEvents: [
			{
				...thread,
				n: 1,
				goal: 2,
				about: "outside-input",
				seat: "h1",
				person: "p1",
				who: "Ann",
				by: ANN,
				work: 1,
				attempt: 2,
				open: true,
				at: AT,
				lastAt: AT,
				count: 3,
				text: "",
			},
		],
		teamQuestions: [
			{
				...thread,
				goal: 2,
				id: 1,
				n: 2,
				text: "Which?",
				recommendation: "Left.",
				options: [{ id: "1", label: "Left" }],
				state: "answered",
				generation: 1,
				askedAt: AT,
				answeredBy: ANN,
				option: "1",
				answer: 3,
				answeredAt: AT,
			},
		],
		teamSaid: [{ ...thread, goal: 2, n: 3, by: ANN, at: AT, vouchedBy: ANN }],
		teamCards: [{ ...thread, card: { root: 1 } }],
		missingChecks: [{ channel, n: 2, at: 0, check: "contrast", why: "blocked", seat: "h1" }],
		sends: [{ channel, author: "person:p1", requestId: "r1", payload: "x", n: 1, at: AT }],
	};
}

const ONE = rowsOf("c1" as ChannelId, "s1" as SessionId);
const OTHER = rowsOf("c2" as ChannelId, "s2" as SessionId);

it("keeps every kind of row as it was written", async () => {
	await write(ONE);
	assert.deepEqual(await read(), ONE);
});

it("clears a channel from every table, its sessions' facts too, and no other channel", async () => {
	await write(ONE);
	await write(OTHER);
	await k.host.root(async (ctx) => (await ctx.get(TestOwner, {})).clear({ channel: "c1" }, ctx), context);
	assert.deepEqual(await read(), OTHER);
});

it("counts a refusal of a team's said again, and writes down each time a person acts", async () => {
	await write({ ...ONE, teams: ONE.teams.map((team) => ({ ...team, outcome: "none", dispatch: "open" })) });
	const act = (name: string, args: unknown[]) =>
		k.host.root(async (ctx) => (await ctx.get(TestOwner, {})).act({ name, args }, ctx), context);
	const world = { boot: "b1", main: "1", lost: [], away: [] };
	const { session } = ONE.teamSeats[0]!;
	const proof = { conversation: "1", stops: 1, heard: [], upTo: 4, wakes: [] };
	for (let again = 0; again < 5; again++) await act("bySeat", [session, proof, world, "claim", null]);
	for (let again = 0; again < 2; again++) await act("review", ["h1", ANN, "starter", world]);
	await act("review", ["h1", ANN, "starter", world]);
	assert.deepEqual(
		(await read()).teamEvents.map(({ about, by, count, text }) => [about, by, count, text]),
		[
			["outside-input", ANN, 3, ""],
			["refused:claim:outside-input", null, 5, ""],
			["reviewed", ANN, 1, "outside-input Ann"],
			["reviewed", ANN, 1, ""],
			["reviewed", ANN, 1, ""],
		],
	);
});
