// A channel: a thing in a project or in Global that holds messages, each at the top level or in the thread of one that
// is. Data only: every facet imports it.
import {
	admin,
	arr,
	defineSummary,
	editor,
	EpochMs,
	type IdOf,
	int,
	listOf,
	lit,
	method,
	nullable,
	obj,
	oneOf,
	opt,
	participant,
	PersonId,
	Server,
	SessionId,
	type Static,
	str,
	union,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { messages } from "./messages.ts";
import { channelsPlugin } from "./plugin.ts";

/** Who wrote a message, by the name they had then. An agent's `handle` is the one its session was started with, or "". */
export const Author = union([
	obj({ kind: lit("person"), person: PersonId, name: str() }),
	obj({ kind: lit("agent"), session: SessionId, handle: str() }),
	obj({ kind: lit("plugin") }),
]);
export type Author = Static<typeof Author>;

/** Whom a message is for. One for `agents` can be read by people and never makes the channel unread. */
export const Audience = oneOf("everyone", "details", "agents");
export type Audience = Static<typeof Audience>;

/** The entry of a session's transcript an answer was taken from. */
export const AnswerSpot = obj({ session: SessionId, conversation: ConversationKey, entry: int({ min: 1 }) });
export type AnswerSpot = Static<typeof AnswerSpot>;

/** Something said, the plugin's posting of a session's answer, or the plugin's own line about a session. */
export const MessageKind = oneOf("said", "answer", "notice");
export type MessageKind = Static<typeof MessageKind>;

const MESSAGE = {
	/** Its number in the channel, from 1, rising. */
	n: int({ min: 1 }),
	/** The number of the message whose thread it is in; 0: it is at the top level. */
	root: int({ min: 0 }),
	author: Author,
	kind: MessageKind,
	/** The composer's parts. None: an answer given as a link alone. */
	parts: arr(SendPart),
	audience: Audience,
	at: EpochMs,
	answer: nullable(AnswerSpot),
};

export const Message = obj(MESSAGE);
export type Message = Static<typeof Message>;

/** A message of the top level, with the number of replies in its thread. */
export const TopMessage = obj({ ...MESSAGE, replies: int({ min: 0 }) });
export type TopMessage = Static<typeof TopMessage>;

/** How large what someone posts may be, its parts as JSON in bytes: a page of a list carries whole messages. */
export const MESSAGE_BYTES_MAX = 30_000;

/** How many messages a list gives at first, and how many more each time it is asked for older ones. */
export const PAGE = 50;

/** Asks a list for its next page of older messages, or for as many as it takes to have message `to`. */
const More = method(obj({ to: opt(int({ min: 1 })) }));

/** What a channel's row says in any list. */
export const ChannelSummary = defineSummary({
	version: 1,
	schema: obj({
		/** The number of the newest message that counts as unread; 0: none. */
		newest: int({ min: 0 }),
		/** How many of its sessions wait for a person. */
		needsYou: int({ min: 0 }),
	}),
	fields: ["newest", "needsYou"],
});
export type ChannelSummary = Static<typeof ChannelSummary.schema>;

export const ChannelView = channelsPlugin.view("channel");

export const ChannelKind = channelsPlugin.thing("channel", {
	version: 1,
	make: { atLeast: editor },
	summary: ChannelSummary,
	/** The top level, newest first. */
	state: { messages: listOf(TopMessage) },
	methods: {
		more: More,
		/** Adds a message, at the top level (`root` 0) or to a thread, and answers its number. */
		post: method(obj({ root: int({ min: 0 }), parts: arr(SendPart, { max: 200 }), audience: Audience }), int()),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["messages", "more"],
			atLeast: { people: viewer, agents: participant },
		},
		// Not `post`: a tick and a method share one name space.
		write: { label: messages.message("tickWrite"), gives: ["read", "post"], atLeast: participant },
		manage: { label: messages.message("tickManage"), for: "people", gives: ["write"], atLeast: editor },
	},
});
export type ChannelId = IdOf<typeof ChannelKind>;
export const ChannelId = str<ChannelId>();

/** What a handle gives a session made for it: what its agent is told, and its model (null: the session defaults'). */
export const Brief = obj({ instructions: str(), model: nullable(ModelChoice) });
export type Brief = Static<typeof Brief>;

const BriefFields = obj({ instructions: opt(str()), model: opt(nullable(ModelChoice)) });

/**
 * A handle: the name a message mentions to start work, and the brief of the session that does it. It comes down to the
 * channels of its place and below. No `make` while mentioning one does nothing: only server code makes one, and nobody
 * is offered it.
 */
export const HandleKind = channelsPlugin.thing("handle", {
	version: 1,
	state: { brief: Brief },
	methods: {
		/** Changes the fields given; the others stay. */
		change: method(BriefFields),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["brief"], atLeast: viewer },
		// Agents at Admin alone: it changes what other agents are told.
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "change"],
			atLeast: { people: editor, agents: admin },
		},
	},
	input: BriefFields,
});
export type HandleId = IdOf<typeof HandleKind>;
export const HandleId = str<HandleId>();

/**
 * An open thread, for whoever has Read on the channel where they see it (`workspace`). Its list grows as one screen asks
 * for older messages, so each screen names itself with an id of its own.
 */
export const Thread = channelsPlugin.remote("thread", {
	version: 1,
	params: { workspace: WorkspaceId, channel: ChannelId, root: int({ min: 1 }), screen: str({ min: 1, max: 100 }) },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		/** The message the thread hangs on; null: there is no such thread, and no replies. */
		first: nullable(TopMessage),
		/** The replies, newest first. */
		replies: listOf(Message),
	},
	methods: { more: More },
});

/** The number of the newest message a person has seen in a channel. */
export const ReadUpTo = channelsPlugin.mark("read-up-to", int({ min: 0 }), 0, { rises: true });

/** The channels at or below a place, by name. */
export const ChannelsBelow = channelsPlugin.selection("channels", {
	kinds: [ChannelKind],
	depth: "below",
	sort: [{ by: "name", dir: "asc" }],
});
