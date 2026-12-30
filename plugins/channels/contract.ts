// A channel: a thing in a project or in Global that holds messages, each at the top level or in the thread of one that
// is. Data only: every facet imports it.
import {
	admin,
	agentTool,
	arr,
	bool,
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
import { thingMentionType } from "@earendil-works/pi-roam/v1/mentions";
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

/**
 * What a line of the plugin's own says, in codes: the page has the words. `failed` and `stopped`: the thread's work did,
 * for a reason as `RunCard`'s. `undelivered`: message `n` of `name` did not reach the session, for one of `REASONS`.
 */
export const Notice = union([
	obj({ about: oneOf("failed", "stopped"), reason: str() }),
	obj({ about: lit("undelivered"), reason: str(), n: int({ min: 1 }), name: str() }),
]);
export type Notice = Static<typeof Notice>;

const MESSAGE = {
	/** Its number in the channel, from 1, rising. */
	n: int({ min: 1 }),
	/** The number of the message whose thread it is in; 0: it is at the top level. */
	root: int({ min: 0 }),
	author: Author,
	kind: MessageKind,
	/** The composer's parts, or an answer's Markdown as one text. None: an answer given as a link alone, or a notice. */
	parts: arr(SendPart),
	/** Of an answer: `details` when it is folded, its first paragraph shown; `everyone` when it is given whole. */
	audience: Audience,
	at: EpochMs,
	/** Where an answer is in its session; null for every other message. */
	answer: nullable(AnswerSpot),
	/** Whether an answer goes on in its session: it was too long for the channel. */
	cut: bool(),
	/** What a notice says; null for every other message. */
	notice: nullable(Notice),
	/** Whether a person sent it by pressing a button: an agent wrote the words. */
	pressed: bool(),
};

export const Message = obj(MESSAGE);
export type Message = Static<typeof Message>;

/** A message of the top level, with the number of replies in its thread. */
export const TopMessage = obj({ ...MESSAGE, replies: int({ min: 0 }) });
export type TopMessage = Static<typeof TopMessage>;

/**
 * Where a run stands. `starting`: its session is being made or its message is on its way. `gone`: its session was
 * removed.
 */
export const Standing = oneOf(
	"starting",
	"working",
	"needs-you",
	"settled",
	"failed",
	"stopped",
	"could-not-start",
	"gone",
);
export type Standing = Static<typeof Standing>;

/** The work of one thread, as its card shows it. The session's name and live state are the session's own, never here. */
export const RunCard = obj({
	/** The thread it belongs to: the number of the message its card is on. */
	root: int({ min: 1 }),
	/** Null until it is made. */
	session: nullable(SessionId),
	/** The handle it was started with: its thing's id, and its name as it was. */
	handle: obj({ handle: str(), name: str() }),
	/** The message that started it (the root itself, or a reply) and its author, who alone may try again. */
	startedWith: int({ min: 1 }),
	startedBy: obj({ person: PersonId, name: str() }),
	standing: Standing,
	since: EpochMs,
	/**
	 * Why it failed, stopped or couldn't start, as a code: Pi Roam's own of a run (`model_error`, `no_model`, `aborted`,
	 * and whatever it adds), or one of `REASONS`. "" without one.
	 */
	reason: str(),
	/** While it works or waits: how many questions are open to people, and until when Pi itself waits; null: it doesn't. */
	questions: int({ min: 0 }),
	wakesAt: nullable(EpochMs),
	/** On one that settled, failed or stopped: a message of the channel waits, and goes with the next one. */
	waiting: bool(),
	/** What its agent says still runs, and what it waits for: "" for nothing. Forgotten when the session next works. */
	declared: obj({ running: str(), waitingFor: str() }),
});
export type RunCard = Static<typeof RunCard>;

/**
 * A button on message `n`, which an agent offered with its answer. Pressed, `text` is sent as the presser's own message:
 * to the thread's run (`handle` null), or as a new thread that starts work with `handle`, by the name it had.
 */
export const Action = obj({
	n: int({ min: 1 }),
	/** "1" to "4", in the order the agent gave them. */
	id: str(),
	label: str(),
	text: str(),
	handle: nullable(obj({ handle: str(), name: str() })),
	/** `expired`: the session worked again. */
	state: oneOf("open", "used", "expired"),
	usedBy: nullable(obj({ person: PersonId, name: str() })),
});
export type Action = Static<typeof Action>;

/** How many buttons an answer may have. */
export const ACTIONS_MAX = 4;

/** Whether a reply that names the run's own handle reaches its session, for those who may send there. */
export function takesReplies({ standing, reason }: Pick<RunCard, "standing" | "reason">): boolean {
	return standing !== "could-not-start" && standing !== "gone" && !(standing === "stopped" && reason === "archived");
}

/**
 * The plugin's own reasons. A run could not start: the server or the call making it ended in between (`interrupted`), Pi
 * Roam refused the session (`refused`), its author may not send there (`no-send`), its worker didn't take the message
 * (`unreachable`). It could not start, or stopped: its session is archived (`archived`). It failed: its worker can't run
 * (`worker`).
 */
export const REASONS = ["interrupted", "refused", "no-send", "unreachable", "archived", "worker"] as const;
export type Reason = (typeof REASONS)[number];

const Answers = oneOf("", "whole", "folded", "link");
/** A channel's settings: how it posts an answer ("": as its place does by default), and how many runs may go at once. */
export const Settings = obj({ answers: Answers, cap: int({ min: 1, max: 100 }) });
export type Settings = Static<typeof Settings>;

/** How large what someone posts may be, its parts as JSON in bytes: a page of a list carries whole messages. */
export const MESSAGE_BYTES_MAX = 30_000;

/** How many messages a list gives at first, and how many more each time it is asked for older ones. */
export const PAGE = 50;

/** A message as the agents of a session read it. */
export const Heard = obj({
	message: int(),
	/** The number of the message whose thread it is in: its own at the top level. */
	thread: int(),
	/** The author's name, and what they are. An agent's is its handle's, or "". */
	from: str(),
	by: oneOf("person", "agent", "channels"),
	/** An agent's session. */
	session: opt(SessionId),
	at: str(),
	for: Audience,
	text: str(),
	/** Whether `text` was too long to give whole. */
	cut: opt(bool()),
	/** An answer whose words, or the rest of them, are in its session alone. */
	answerIn: opt(SessionId),
	replies: opt(int()),
	/** Its author sent it by pressing a button: an agent wrote the words. */
	pressed: opt(lit(true)),
	/** Whether its author may send to the agents that read it. */
	maySend: bool(),
});
export type Heard = Static<typeof Heard>;

/** How many messages an agent reads at a time. */
export const HEARD_MAX = 20;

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

/** The channel of pages from before posts had an id of their client's: they stay open through an update, and go on. */
export const ChannelKindV1 = channelsPlugin.thing("channel", {
	version: 1,
	make: { atLeast: editor },
	summary: ChannelSummary,
	state: {
		/** The top level, newest first. */
		messages: listOf(TopMessage),
		/** The runs, newest thread first: always those of every message `messages` has, and maybe some older ones. */
		runs: listOf(RunCard),
		settings: Settings,
	},
	methods: {
		/** Loads older `messages`, with their `runs`. */
		more: More,
		/** The messages before number `before` (none: the newest), oldest first, for the agents of a session. */
		history: method(
			obj({ root: int({ min: 0 }), before: opt(int({ min: 1 })), limit: opt(int({ min: 1, max: HEARD_MAX })) }),
			obj({ messages: arr(Heard), older: bool() }),
		),
		/** Adds a message, at the top level (`root` 0) or to a thread, and answers its number. */
		post: method(obj({ root: int({ min: 0 }), parts: arr(SendPart, { max: 200 }), audience: Audience }), int()),
		/**
		 * Tries a run that could not start again: its author alone may, since it goes out in their name. (Pi Roam keeps the
		 * name `retry` for itself.)
		 */
		tryAgain: method(obj({ root: int({ min: 1 }) })),
		/**
		 * Presses button `action` of message `n`: sends its text as the caller's own message, and answers where that is.
		 * People only, and only the first press counts.
		 */
		press: method(obj({ n: int({ min: 1 }), action: str({ max: 10 }) }), obj({ root: int(), n: int() })),
		/** Changes the settings given; the others stay. */
		configure: method(obj({ answers: opt(Answers), cap: opt(int({ min: 1, max: 100 })) })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["messages", "runs", "settings", "more", "history"],
			atLeast: { people: viewer, agents: participant },
		},
		// Not `post`: a tick and a method share one name space.
		write: {
			label: messages.message("tickWrite"),
			gives: ["read", "post", "tryAgain", "press"],
			atLeast: participant,
		},
		manage: { label: messages.message("tickManage"), for: "people", gives: ["write", "configure"], atLeast: editor },
	},
});
/**
 * What a client calls one of its posts, new for each: sent again with the same words under it, as when the answer to the
 * first was lost, it is the post there is. Left out, each is a post of its own.
 */
const RequestId = opt(str({ min: 1, max: 200 }));

export const ChannelKind = ChannelKindV1.evolve((e) =>
	e
		.args(
			"post",
			obj({
				root: int({ min: 0 }),
				parts: arr(SendPart, { max: 200 }),
				audience: Audience,
				requestId: RequestId,
			}),
		)
		.args("press", obj({ n: int({ min: 1 }), action: str({ max: 10 }), requestId: RequestId }))
		/**
		 * The message the caller's post `requestId` became; null: it never came. That is final: should it come after all, it
		 * is refused.
		 */
		.addMethod("lookup", obj({ requestId: str({ min: 1, max: 200 }) }), nullable(int()))
		.changeTick("write", { gives: ["read", "post", "tryAgain", "press", "lookup"] }),
);
export type ChannelId = IdOf<typeof ChannelKind>;
export const ChannelId = str<ChannelId>();

/** What a handle gives a session made for it: what its agent is told, and its model (null: the session defaults'). */
export const Brief = obj({ instructions: str(), model: nullable(ModelChoice) });
export type Brief = Static<typeof Brief>;

const BriefFields = obj({ instructions: opt(str()), model: opt(nullable(ModelChoice)) });

/**
 * A handle: the name a message mentions to start work, and the brief of the session that does it. It comes down to the
 * channels of its place and below.
 */
export const HandleKind = channelsPlugin.thing("handle", {
	version: 1,
	// Agents at Admin alone, as to change one: it says what other agents are told.
	make: { atLeast: { people: editor, agents: admin } },
	state: { brief: Brief },
	methods: {
		/** Changes the fields given; the others stay. */
		change: method(BriefFields),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["brief"], atLeast: viewer },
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

/** The tools a run's main agent has besides, as it calls them. */
export const OFFER = agentTool(ChannelKind.name, "offer");
export const DECLARE = agentTool(ChannelKind.name, "declare");

/** The mention of a handle, by its thing: a rename breaks none. */
export const HandleMention = thingMentionType(HandleKind);

const SPOT = { channel: ChannelId, root: int({ min: 1 }), n: int({ min: 1 }) };

/**
 * One message of a channel. Kept in transcripts, which are never migrated: it may only gain optional fields. It names no
 * place: a channel is opened from where the message is shown.
 */
export const MessageSpot = obj(SPOT);
export type MessageSpot = Static<typeof MessageSpot>;

/**
 * A channel's message as an input of its session: where it was written and the words its author wrote, which are what the
 * transcript draws. Kept as `MessageSpot` is.
 */
export const MessageEntry = channelsPlugin.entry<MessageSpot & { readonly text: string }>("message");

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
		/** The thread's run; null: it has none. */
		run: nullable(RunCard),
		/** The replies, newest first. */
		replies: listOf(Message),
		/** The buttons on `replies`: always those of every reply loaded, and maybe some older ones. */
		actions: listOf(Action),
	},
	methods: { more: More },
});

/** The thread a channel started a session for. */
export const Origin = obj({ session: SessionId, channel: ChannelId, root: int({ min: 1 }) });
export type Origin = Static<typeof Origin>;

/** How many sessions `Origins` has at most: the newest. */
export const ORIGINS_MAX = 500;

/**
 * Which sessions channels started, for whoever is signed in: only those whose channel they may read, live. For a page's
 * list of sessions, which has one hold of it. Each may be opened from its session: the channel is in reach there.
 */
export const Origins = channelsPlugin.remote("origins", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { list: arr(Origin) },
	methods: {},
});

/** The number of the newest message a person has seen in a channel. */
export const ReadUpTo = channelsPlugin.mark("read-up-to", int({ min: 0 }), 0, { rises: true });

/** The channels at or below a place, by name. */
export const ChannelsBelow = channelsPlugin.selection("channels", {
	kinds: [ChannelKind],
	depth: "below",
	sort: [{ by: "name", dir: "asc" }],
});
