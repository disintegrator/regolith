// The plugin's store: one owner for all its tables, so that a write may change several at once. Server code of this
// plugin only: it checks no caller, the things layer lets them in.
import {
	and,
	arr,
	eq,
	EpochMs,
	epochNow,
	type FacetHost,
	gt,
	int,
	method,
	nullable,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	type SessionId,
	type StoreSelf,
	type Tx,
} from "@earendil-works/pi-roam/v1";
import { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { AnswerSpot, Audience, Author, ChannelId, Message, MessageKind, RunCard, TopMessage } from "./contract.ts";
import { channelsPlugin } from "./plugin.ts";
import { CARD, cardOf } from "./run-rows.ts";
import { Actions, Facts, type MessageRow, Messages, Outbox, Runs } from "./tables.ts";

/** The audiences whose messages count as unread. */
const COUNTED = ["everyone", "details"] satisfies Audience[];

export const NewMessage = obj({
	channel: ChannelId,
	root: int(),
	author: Author,
	kind: MessageKind,
	parts: arr(SendPart),
	audience: Audience,
	answer: nullable(AnswerSpot),
});

/** The newest message that counts as unread: its number and time, 0 for none. */
const Newest = obj({ n: int(), at: EpochMs });

export const ChannelStore = channelsPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		/** The top level of a channel, newest first. */
		top: queries(TopMessage, { of: obj({ channel: ChannelId }), one: obj({ channel: ChannelId, n: int() }) }),
		/** The replies of a thread, newest first. */
		replies: queries(Message, { of: obj({ channel: ChannelId, root: int() }) }),
		/** Adds a message with the channel's next number, and answers it; 0: it is a reply and its thread isn't there. */
		add: method(NewMessage, int()),
		newest: method(obj({ channel: ChannelId }), Newest),
		/** A channel's runs as their cards have them, the newest thread first. */
		runs: queries(RunCard, {
			of: obj({ channel: ChannelId }),
			one: obj({ channel: ChannelId, root: int() }),
		}),
		/** How many of a channel's runs wait for a person. */
		needsYou: method(obj({ channel: ChannelId }), int()),
		/** The channels anything was said in. */
		spoken: method(obj({}), arr(ChannelId)),
		/** Removes all there is of a channel. Safe to repeat. */
		clear: method(obj({ channel: ChannelId })),
	},
});

const SHOWN = ["n", "root", "author", "kind", "parts", "audience", "at", "answer"] as const;

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ChannelStore, (_params, self) => {
		const tables = openTables(self);
		const { messages } = tables;
		return {
			top: self.queries(
				messages,
				{ map: shownAtTop, reads: [...SHOWN, "replies"] },
				{
					// by_root
					of: ({ channel }: { channel: ChannelId }) => inThread(channel, 0),
					// The key.
					one: ({ channel, n }: { channel: ChannelId; n: number }) =>
						query(Messages).where((row) => and(eq(row.channel, channel), eq(row.n, n), eq(row.root, 0))),
				},
			),
			replies: self.queries(
				messages,
				{ map: shown, reads: SHOWN },
				// by_root
				{ of: ({ channel, root }: { channel: ChannelId; root: number }) => inThread(channel, root) },
			),
			add: ({ channel, root, author, kind, parts, audience, answer }, ctx) =>
				self.tx(async (tx) => {
					const first = root === 0 ? undefined : await tx.get(messages, { channel, n: root });
					if (root !== 0 && first?.root !== 0) return 0;
					// The key, from its end.
					const last = await tx.page(
						messages,
						query(Messages)
							.where((row) => eq(row.channel, channel))
							.orderBy((row) => row.n, "desc"),
						1,
					);
					const n = (last.items[0]?.n ?? 0) + 1;
					const at = epochNow();
					const none = 0 as EpochMs;
					tx.put(messages, {
						channel,
						n,
						root,
						author,
						kind,
						parts,
						audience,
						at,
						editedAt: none,
						deletedAt: none,
						answer,
						replies: 0,
					});
					if (first !== undefined) tx.update(messages, { channel, n: root }, { replies: first.replies + 1 });
					return n;
				}, ctx),
			newest: ({ channel }, ctx) =>
				self.tx(async (tx) => {
					let newest: Pick<MessageRow, "n" | "at"> = { n: 0, at: 0 as EpochMs };
					for (const audience of COUNTED) {
						// by_audience
						const { items } = await tx.page(
							messages,
							query(Messages)
								.where((row) => and(eq(row.channel, channel), eq(row.audience, audience)))
								.orderBy((row) => row.n, "desc"),
							1,
						);
						const [last] = items;
						if (last !== undefined && last.n > newest.n) newest = last;
					}
					return { n: newest.n, at: newest.at };
				}, ctx),
			runs: self.queries(
				tables.runs,
				{ map: cardOf, reads: CARD },
				{
					// The key, both.
					of: ({ channel }: { channel: ChannelId }) =>
						query(Runs)
							.where((row) => eq(row.channel, channel))
							.orderBy((row) => row.root, "desc"),
					one: ({ channel, root }: { channel: ChannelId; root: number }) =>
						query(Runs).where((row) => and(eq(row.channel, channel), eq(row.root, root))),
				},
			),
			needsYou: ({ channel }, ctx) =>
				// by_standing
				tables.runs.count(
					query(Runs).where((row) => and(eq(row.standing, "needs-you"), eq(row.channel, channel))),
					ctx,
				),
			spoken: (_args, ctx) =>
				self.tx(async (tx) => {
					const found: ChannelId[] = [];
					for (;;) {
						// The key, from one channel's first message to the next one's: never every message.
						const past = found.at(-1);
						const rest = query(Messages).orderBy((row) => row.channel, "asc");
						const { items } = await tx.page(
							messages,
							past === undefined ? rest : rest.where((row) => gt(row.channel, past)),
							1,
						);
						if (items[0] === undefined) break;
						found.push(items[0].channel);
					}
					return found;
				}, ctx),
			clear: ({ channel }, ctx) => self.tx((tx) => clearChannel(tx, tables, channel), ctx),
		};
	});
}

/** Every table, opened by their one owner. */
export function openTables(self: Pick<StoreSelf<PiRoamPrincipal>, "table">) {
	return {
		messages: self.table(Messages),
		actions: self.table(Actions),
		runs: self.table(Runs),
		outbox: self.table(Outbox),
		facts: self.table(Facts),
	};
}

/** Removes all there is of `channel` in `tables`. */
export async function clearChannel(
	tx: Tx,
	{ messages, actions, runs, outbox, facts }: ReturnType<typeof openTables>,
	channel: ChannelId,
): Promise<null> {
	// Facts name their session alone: read which are this channel's before its runs go.
	const ofChannel = query(Runs).where((row) => eq(row.channel, channel));
	const sessions: SessionId[] = [];
	for await (const { session } of tx.rows(runs, ofChannel)) sessions.push(session);
	for (const session of sessions) tx.delete(facts, { session });
	tx.deleteWhere(messages, (row) => eq(row.channel, channel));
	tx.deleteWhere(actions, (row) => eq(row.channel, channel));
	tx.deleteWhere(runs, (row) => eq(row.channel, channel));
	tx.deleteWhere(outbox, (row) => eq(row.channel, channel));
	return null;
}

/** The messages right under `root` (0: the top level) in `channel`, newest first. */
function inThread(channel: ChannelId, root: number) {
	return query(Messages)
		.where((row) => and(eq(row.channel, channel), eq(row.root, root)))
		.orderBy((row) => row.n, "desc");
}

/** A stored message as the contract has it: `add` alone writes one, checked by the contract's own schemas. */
function shown({ n, root, author, kind, parts, audience, at, answer }: Pick<MessageRow, (typeof SHOWN)[number]>) {
	return { n, root, author, kind, parts, audience, at, answer } as Message;
}

function shownAtTop(row: Pick<MessageRow, (typeof SHOWN)[number] | "replies">): TopMessage {
	return { ...shown(row), replies: row.replies };
}
