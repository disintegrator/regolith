// What is kept of teams, beside `tables.ts` in the same store, and by its rules: no null but in a `json(...)` column, no
// schema of Pi Roam's, and another column or index takes a new version once it ran somewhere. Nothing starts a team yet.
//
// What may be shown to whoever reads the channel is apart from what may not: `teams`, `team-works` and `team-events` name
// purposes and states; briefs and results are in `team-texts` alone, a handle's instructions in `team-seats`.
import {
	arr,
	bool,
	type EpochMs as Time,
	int,
	json,
	nullable,
	obj,
	type SessionId as Session,
	str,
	unknown,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ChannelId } from "./contract.ts";
import { channelsPlugin } from "./plugin.ts";

const EpochMs = int<Time>();
const SessionId = str<Session>();
const StoredPerson = obj({ person: str(), name: str() });

/** The work of a thread that a team does, in place of a run: a thread has one of the two, or neither. */
export const Teams = channelsPlugin.table("teams", {
	version: 1,
	columns: {
		channel: ChannelId,
		root: int(),
		/** The goal it works for now, from 1. Its works, events and wakes name theirs. */
		goal: int(),
		/** Where its sessions are made. */
		project: str<WorkspaceId>(),
		startedWith: int(),
		startedBy: json(StoredPerson, { version: 1 }),
		startedAt: EpochMs,
		/** When this goal began, and until when it may hand out work; 0: without an end. */
		goalAt: EpochMs,
		deadline: EpochMs,
		/** When its facilitator was first woken for this goal; 0: its seats are being made. */
		wokenAt: EpochMs,
		/** `open` or `paused`; who paused it, or null where the server did, for `pausedWhy`. */
		dispatch: str(),
		pausedBy: json(nullable(StoredPerson), { version: 1 }),
		pausedWhy: str(),
		pausedAt: EpochMs,
		/** The newest message a person wrote to it. */
		input: int(),
		/** `none`, `complete`, `partial`, `failed`, `cancelled` or `unconfirmed`; who ended it, if a person did. */
		outcome: str(),
		endedBy: json(nullable(StoredPerson), { version: 1 }),
		endedAt: EpochMs,
		/** The message its answer is; 0: none. */
		answer: int(),
		/** The run that said it is finished, what it had seen, and how far its answer is. */
		finish: json(
			nullable(
				obj({
					generation: int(),
					first: int(),
					input: int(),
					outcome: str(),
					/** `accepted`, `posted`, `overtaken` or `unconfirmed`. */
					state: str(),
					/** When it was accepted. */
					at: EpochMs,
				}),
			),
			{ version: 1 },
		),
		/** The start of the server that last compared all of this with sessions and rights. */
		recheckedBy: str(),
		/** How much was used for this goal: work given to members, turns of the facilitator, reminders. */
		assigned: int(),
		turns: int(),
		reminders: int(),
	},
	key: ["channel", "root"],
	indexes: { by_outcome: ["outcome", "channel", "root"] },
});

/** A seat of a team, once for each session that ever sat in it. */
export const TeamSeats = channelsPlugin.table("team-seats", {
	version: 1,
	columns: {
		channel: ChannelId,
		root: int(),
		seat: str(),
		/** From 1, rising with each session in its place. */
		generation: int(),
		/** `facilitator` or `member`. */
		role: str(),
		/** The handle as it was confirmed: another try takes these, whatever became of it. "": the built-in facilitator. */
		handle: str(),
		handleName: str(),
		/** For its session alone: no query of a channel's readers may have it. */
		instructions: str(),
		/** Which version of the built-in facilitator's brief these are; 0: they are a handle's. */
		briefVersion: int(),
		model: json(nullable(obj({ provider: str(), model: str(), thinking: str() })), { version: 1 }),
		/** "": none is known. */
		session: SessionId,
		conversation: str(),
		/**
		 * `unmade`: no session; `making`: whether there is one isn't known until it is written down; `made`: its maker still
		 * has rights of their own there; `ready`; `gone`: the session was removed.
		 */
		setup: str(),
		retired: bool(),
		/** The worker its tools were installed on last. */
		readyOn: str(),
		/** Up to where its transcripts were looked at, and the Stops known of. */
		heardUpTo: int(),
		stops: int(),
		/** `running`, `parked` or `idle`; when it was told, and to which start of the server. */
		now: str(),
		toldAt: EpochMs,
		toldTo: str(),
	},
	key: ["channel", "root", "seat", "generation"],
	indexes: { by_session: ["session", "channel", "root", "seat", "generation"] },
});

/** A piece of work of a seat. */
export const TeamWorks = channelsPlugin.table("team-works", {
	version: 1,
	columns: {
		channel: ChannelId,
		root: int(),
		goal: int(),
		/** From 1 in each goal. */
		n: int(),
		seat: str(),
		generation: int(),
		/** Rises each time it is woken for anew. */
		attempt: int(),
		/**
		 * `waiting` for its inputs, `queued`, `claimed`, `held` (its result, until the team may go on), and, over: `submitted`,
		 * `blocked`, `stopped`, `cancelled`, or `seen`, a facilitator's that a later one took the place of.
		 */
		state: str(),
		/** What it is for, in words everyone in the channel may read. */
		purpose: str(),
		/** Work given out at once. */
		batch: int(),
		/** The check it does, "" for none, and whether the goal needs it. */
		check: str(),
		required: bool(),
		/** Whether it changes files: one at a time does. */
		writes: bool(),
		/** The works whose results go with it. */
		inputs: json(arr(int()), { version: 1 }),
		/** The newest message of a person's its brief tells of. */
		input: int(),
		/** Which result it has; "": none. */
		version: str(),
		/** The people whose words are in its brief. */
		authors: json(arr(StoredPerson), { version: 1 }),
		/** 0: not yet. */
		releasedAt: EpochMs,
		claimedAt: EpochMs,
		endedAt: EpochMs,
		/** When its seat was reminded of it, its turn being over with nothing handed in; 0: not yet. */
		remindedAt: EpochMs,
	},
	key: ["channel", "root", "goal", "n"],
});

/** What a work's seat is told, and what it handed in or why it is blocked: for the seats of its team alone. */
export const TeamTexts = channelsPlugin.table("team-texts", {
	version: 1,
	columns: { channel: ChannelId, root: int(), goal: int(), n: int(), brief: str(), result: str() },
	key: ["channel", "root", "goal", "n"],
});

/** The word to a seat that there is work for it, until it is claimed. */
export const TeamWakes = channelsPlugin.table("team-wakes", {
	version: 1,
	columns: {
		channel: ChannelId,
		root: int(),
		goal: int(),
		work: int(),
		attempt: int(),
		/**
		 * `ready` to go out, `held` while its team or seat may get nothing, `sent`, or `failed`: it couldn't be sent, and
		 * waits for a person.
		 */
		state: str(),
		at: EpochMs,
	},
	key: ["channel", "root", "goal", "work"],
	indexes: { by_state: ["state", "at", "channel", "root", "goal", "work"] },
});

/** What happened in a team, in order. `open`: it waits for a person. */
export const TeamEvents = channelsPlugin.table("team-events", {
	version: 1,
	columns: {
		channel: ChannelId,
		root: int(),
		n: int(),
		goal: int(),
		about: str(),
		seat: str(),
		/** Whom it is about, where it is about a person. */
		person: str(),
		who: str(),
		/** Who did it, where a person acted: had the team or a seat go on, or a seat leave. */
		by: json(nullable(StoredPerson), { version: 1 }),
		/** The work and attempt it is about; 0: none. */
		work: int(),
		attempt: int(),
		open: bool(),
		/** The same again only counts: when it was first and last, and how often. */
		at: EpochMs,
		lastAt: EpochMs,
		count: int(),
		/** What a late result said, or an answer that came too late: for its team alone. */
		text: str(),
	},
	key: ["channel", "root", "n"],
	indexes: { by_open: ["channel", "root", "open", "n"], by_about: ["channel", "root", "about", "seat", "n"] },
});

/** What a team asked people, each question a message in its thread. */
export const TeamQuestions = channelsPlugin.table("team-questions", {
	version: 1,
	columns: {
		channel: ChannelId,
		root: int(),
		goal: int(),
		/** From 1 in each goal. */
		id: int(),
		/** The message it is. */
		n: int(),
		text: str(),
		recommendation: str(),
		options: json(arr(obj({ id: str(), label: str() })), { version: 1 }),
		/** `open`, `answered`, or `closed`: the team was over first. */
		state: str(),
		/** Which session in the facilitator's seat asked. */
		generation: int(),
		askedAt: EpochMs,
		answeredBy: json(nullable(StoredPerson), { version: 1 }),
		/** The option that was pressed; "": it was answered in words, or isn't yet. */
		option: str(),
		/** The message that answered it; 0: none. */
		answer: int(),
		answeredAt: EpochMs,
	},
	key: ["channel", "root", "goal", "id"],
});

/** The messages people wrote to a team. Their words are the messages'. */
export const TeamSaid = channelsPlugin.table("team-said", {
	version: 1,
	columns: {
		channel: ChannelId,
		root: int(),
		goal: int(),
		n: int(),
		by: json(StoredPerson, { version: 1 }),
		at: EpochMs,
		/** Who answers for it since its author may not send to the team any more; null: its author. */
		vouchedBy: json(nullable(StoredPerson), { version: 1 }),
	},
	key: ["channel", "root", "goal", "n"],
});

/**
 * What a channel's readers are told of each team: worked out from all of it in the transaction that changes it
 * (`team-card.ts`), so that a list of them reads nothing else, and nothing else gets out.
 */
export const TeamCards = channelsPlugin.table("team-cards", {
	version: 1,
	columns: { channel: ChannelId, root: int(), card: json(unknown(), { version: 1 }) },
	key: ["channel", "root"],
});

/** The required checks nobody did, by the answer that says so. `why`: a state of `team-works`, never what a seat said. */
export const MissingChecks = channelsPlugin.table("missing-checks", {
	version: 1,
	columns: { channel: ChannelId, n: int(), at: int(), check: str(), why: str(), seat: str() },
	key: ["channel", "n", "at"],
});

/** What each author's client called its posts, so that one sent twice is stored once. */
export const Sends = channelsPlugin.table("sends", {
	version: 1,
	columns: {
		channel: ChannelId,
		/** `person:<id>` or `agent:<session>`. */
		author: str(),
		requestId: str(),
		/** A digest of all that was sent. */
		payload: str(),
		/** The message it became; 0: somebody was told that it never came, so it never may. */
		n: int(),
		at: EpochMs,
	},
	key: ["channel", "author", "requestId"],
});
