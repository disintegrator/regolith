// Everything the plugin keeps in tables. What is stored has schemas of its own, without bounds: the contract checks what
// is written, and a change of one of Pi Roam's schemas can't make stored rows unreadable. A column holds no null: "" or
// 0 stands for none. A word that says which of several cases a row is (`kind`, `standing`, `state`) is plain text, typed
// where it is read, so a new case needs no new version.
//
// Any other change here, an index too, needs a new version and a migration once the plugin has run somewhere.
import {
	arr,
	bool,
	type ColumnsOf,
	type EpochMs as Time,
	int,
	json,
	lit,
	nullable,
	obj,
	type RowOf,
	type SessionId as Session,
	type Static,
	str,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { ChannelId } from "./contract.ts";
import { channelsPlugin } from "./plugin.ts";

const EpochMs = int<Time>();
const SessionId = str<Session>();

const StoredPerson = obj({ person: str(), name: str() });

const StoredAuthor = union([
	obj({ kind: lit("person"), person: str(), name: str() }),
	/** `handle`: the name of the handle its session was started with, as it was. */
	obj({ kind: lit("agent"), session: str(), handle: str() }),
	obj({ kind: lit("plugin") }),
]);

const StoredParts = arr(union([str(), obj({ kind: lit("mention"), type: str(), subject: unknown(), label: str() })]));
export type StoredParts = Static<typeof StoredParts>;

/** Every message of every channel. */
export const Messages = channelsPlugin.table("messages", {
	version: 1,
	columns: {
		channel: ChannelId,
		/** From 1 in each channel, rising. */
		n: int(),
		/** 0: at the top level; else the `n` of its thread's first message. */
		root: int(),
		author: json(StoredAuthor, { version: 1 }),
		/** `said`, `answer` or `notice`. */
		kind: str(),
		parts: json(StoredParts, { version: 1 }),
		/** `everyone`, `details` or `agents`. */
		audience: str(),
		at: EpochMs,
		editedAt: EpochMs,
		deletedAt: EpochMs,
		answer: json(nullable(obj({ session: str(), conversation: str(), entry: int() })), { version: 1 }),
		/** On a top-level message: how many messages its thread has beside it, whoever they are for. */
		replies: int(),
	},
	key: ["channel", "n"],
	indexes: { by_root: ["channel", "root", "n"], by_audience: ["channel", "audience", "n"] },
});

/** The buttons on messages. */
export const Actions = channelsPlugin.table("actions", {
	version: 1,
	columns: {
		channel: ChannelId,
		n: int(),
		id: str(),
		/** The thread message `n` is in. */
		root: int(),
		label: str(),
		text: str(),
		/** The handle a press starts work with, and its name as it was; "": the thread's own run. */
		handle: str(),
		handleName: str(),
		/** `open`, `used` or `expired`. */
		state: str(),
		usedBy: json(nullable(StoredPerson), { version: 1 }),
		usedAt: EpochMs,
	},
	key: ["channel", "n", "id"],
	indexes: { by_root: ["channel", "root", "n", "id"] },
});

/** The work of a thread: one run, one session, one card. */
export const Runs = channelsPlugin.table("runs", {
	version: 1,
	columns: {
		channel: ChannelId,
		root: int(),
		/** "" until it is made. */
		session: SessionId,
		handle: str(),
		handleName: str(),
		/** The message that started it: the root itself, or a reply. */
		startedWith: int(),
		startedBy: json(StoredPerson, { version: 1 }),
		startedAt: EpochMs,
		/** `starting`, `working`, `needs-you`, `settled`, `failed`, `stopped`, `could-not-start` or `gone`. */
		standing: str(),
		reason: str(),
		since: EpochMs,
		/** The newest channel message sent to the session; 0 once it is taken up. */
		asked: int(),
		/** The entry of the newest answer posted. */
		posted: int(),
		/** The newest entry read when the run last settled. */
		settledUpTo: int(),
		/** The message of the thread up to which the session was told. */
		heardUpTo: int(),
		/** What the agent says goes on: "" for nothing. */
		declared: json(obj({ running: str(), waitingFor: str() }), { version: 1 }),
		/** The buttons for its next answer. */
		offered: json(arr(obj({ label: str(), text: str(), handle: str(), handleName: str() })), { version: 1 }),
	},
	key: ["channel", "root"],
	indexes: { by_session: ["session", "channel", "root"], by_standing: ["standing", "channel", "root"] },
});

/** The channel messages on their way to a session. A delivered one's row is gone. */
export const Outbox = channelsPlugin.table("outbox", {
	version: 1,
	columns: {
		channel: ChannelId,
		n: int(),
		session: SessionId,
		author: json(StoredPerson, { version: 1 }),
		/** `steer` or `followUp`. */
		whenBusy: str(),
		/** `waiting` or `failed`. */
		state: str(),
		tries: int(),
		error: str(),
	},
	key: ["channel", "n"],
	indexes: { by_session: ["session", "channel", "n"], by_state: ["state", "channel", "n"] },
});

/** What the worker of a run's session told last. */
export const Facts = channelsPlugin.table("facts", {
	version: 1,
	columns: {
		session: SessionId,
		active: bool(),
		wakeAt: EpochMs,
		open: json(arr(obj({ request: str(), type: str() })), { version: 1 }),
		at: EpochMs,
		/** The run of the worker that told them. */
		incarnation: str(),
		/** How many times it told any; 0: never. */
		told: int(),
	},
	key: ["session"],
});

export type MessageRow = RowOf<ColumnsOf<typeof Messages>>;
