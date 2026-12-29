// What the plugin keeps, before the code that uses all of it: every table opens, keeps a row of each shape its schemas
// allow as it was written, and loses all of a channel with it. An owner of the test's own opens the tables, since the
// plugin's store has no writes yet for most of them.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	defineFacet,
	type EpochMs,
	method,
	type PutRowOf,
	type ColumnsOf,
	obj,
	query,
	type SessionId,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { type ChannelId, HandleKind } from "../contract.ts";
import { serveHandles } from "../handles.ts";
import { channelsPlugin } from "../plugin.ts";
import { clearChannel, openTables } from "../store.ts";
import { Actions, Facts, Messages, Outbox, Runs } from "../tables.ts";

const TestOwner = channelsPlugin.local("test-owner", {
	version: 1,
	params: {},
	members: {
		write: method(unknown()),
		read: method(obj({}), unknown()),
		clear: method(obj({ channel: unknown() })),
	},
});

type Row<D> = PutRowOf<ColumnsOf<D>>;
type Rows = {
	messages: Row<typeof Messages>[];
	actions: Row<typeof Actions>[];
	runs: Row<typeof Runs>[];
	outbox: Row<typeof Outbox>[];
	facts: Row<typeof Facts>[];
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
					return null;
				}, ctx),
			read: async (_args, ctx) => ({
				messages: (await tables.messages.page(query(Messages), 100, ctx)).items,
				actions: (await tables.actions.page(query(Actions), 100, ctx)).items,
				runs: (await tables.runs.page(query(Runs), 100, ctx)).items,
				outbox: (await tables.outbox.page(query(Outbox), 100, ctx)).items,
				facts: (await tables.facts.page(query(Facts), 100, ctx)).items,
			}),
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
