// The plugin's store: one owner for all its tables, so that a write may change several at once. Server code of this
// plugin only: it checks no caller, the things layer lets them in.
import {
	and,
	arr,
	bool,
	type ColumnsOf,
	type Context,
	eq,
	EpochMs,
	epochNow,
	type FacetHost,
	gt,
	int,
	lit,
	lt,
	method,
	ne,
	nullable,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	type Reference,
	type RowOf,
	SessionId,
	type Static,
	type StoreSelf,
	str,
	type Tx,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import {
	Action,
	AnswerSpot,
	Audience,
	Author,
	ChannelId,
	Message,
	MessageKind,
	type Notice,
	Origin,
	RunCard,
	Standing,
	TopMessage,
	Question,
	TeamCard,
} from "./contract.ts";
import { channelsPlugin } from "./plugin.ts";
import { ToldFacts, WorkerFacts } from "./own.ts";
import { ACTION, actionOf, attach, Button, expire, isOpen, NOTHING, Offer, offer, use } from "./action-rows.ts";
import {
	Beginning,
	beginAgain,
	Begun,
	CARD,
	cardOf,
	couldNotStart,
	delivered,
	firstWaiting,
	FollowedRun,
	followUp,
	forget,
	interrupted,
	isFull,
	isOver,
	linkSession,
	notDelivered,
	NotTaken,
	putRun,
	queue,
	runOf,
	runToStand,
	shut,
	stand,
	standsNow,
	Stood,
	takeAsTold,
	tell,
	type Tables,
	Waiting,
} from "./run-rows.ts";
import { cardOf as teamCardOf } from "./team-card.ts";
import { type answered, deaf, type Refused } from "./team-rules.ts";
import { keepSent, Lookup, lookUp, Request, sentAs } from "./sends.ts";
import {
	actOn,
	type ActArgs,
	clearTeams,
	goingTeams,
	hasTeam,
	putTeam,
	readTeam,
	type TeamActs,
	threadsOf,
	uncheck,
	TeamBeginning,
	type Thread,
} from "./team-rows.ts";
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
} from "./team-tables.ts";
import { Actions, Facts, type MessageRow, Messages, Outbox, Runs } from "./tables.ts";

/** The audiences whose messages count as unread. */
const COUNTED = ["everyone", "details"] satisfies Audience[];

/** A message's kind as it is kept: an answer that goes on in its session is one of its own, and so is a pressed text. */
export const StoredKind = union([MessageKind, lit("cut-answer"), lit("pressed")]);
export type StoredKind = Static<typeof StoredKind>;

export const NewMessage = obj({
	channel: ChannelId,
	root: int(),
	author: Author,
	kind: StoredKind,
	/** Of a notice: its codes, in the order `noticeParts` puts them. */
	parts: arr(SendPart),
	audience: Audience,
	answer: nullable(AnswerSpot),
	/** The button its author pressed to send it, which this uses up. */
	pressed: opt(Button),
	/** What its author's client calls it, if it does: the same again is stored once. */
	request: opt(Request),
});

const SeatOf = obj({
	channel: ChannelId,
	root: int(),
	role: str(),
	setup: str(),
	retired: bool(),
	heardUpTo: int(),
	readyOn: str(),
});
export const WakeReady = obj({ channel: ChannelId, root: int(), goal: int(), work: int(), attempt: int() });
export type WakeReady = Static<typeof WakeReady>;

/** What a thread is told of its session: an answer, or a line of the plugin's own. */
const Told = obj({
	author: Author,
	kind: StoredKind,
	parts: arr(SendPart),
	audience: Audience,
	answer: nullable(AnswerSpot),
});
export type Told = Static<typeof Told>;

/** `notice` as a line of the plugin's in a thread. */
export function lineOf(notice: Notice): Told {
	return {
		author: { kind: "plugin" },
		kind: "notice",
		parts: noticeParts(notice),
		audience: "everyone",
		answer: null,
	};
}

/** The newest message that counts as unread: its number and time, 0 for none. */
const Newest = obj({ n: int(), at: EpochMs });

const RUN = { channel: ChannelId, root: int() };

const ToTeam = obj({ message: NewMessage, goal: int(), answers: nullable(obj({ id: int(), option: str() })) });
/** `sent`: it was before. `not`: why the team can't get it, and who was first where somebody was. */
const TeamTold = union([
	obj({ kind: oneOf("told", "sent"), n: int() }),
	obj({ kind: lit("not"), why: str(), who: str() }),
]);
export type TeamTold = Static<typeof TeamTold>;

export const ChannelStore = channelsPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		/** The top level of a channel, newest first. */
		top: queries(TopMessage, { of: obj({ channel: ChannelId }), one: obj({ channel: ChannelId, n: int() }) }),
		/** The replies of a thread, newest first. */
		replies: queries(Message, { of: obj({ channel: ChannelId, root: int() }) }),
		/**
		 * Adds a message with the channel's next number, and answers it; 0: it is a reply and its thread isn't there. One
		 * sent again answers the number it has.
		 */
		add: method(NewMessage, int()),
		/** Where the message a post became before is; null: it became none. Refused as in `sends.ts`. */
		sent: method(
			obj({ channel: ChannelId, author: Author, request: Request }),
			nullable(obj({ root: int(), n: int() })),
		),
		/** Which message a post became; 0: it never came, which is final. */
		lookup: method(Lookup, int()),
		/** The messages of thread `root` before number `before`, newest first; the thread's first one last, if there is room. */
		older: method(obj({ ...RUN, before: int(), limit: int() }), arr(TopMessage)),
		/** The thread message `n` is a reply in; 0: it is at the top level; null: there is no such message. */
		rootOf: method(obj({ channel: ChannelId, n: int() }), nullable(int())),
		newest: method(obj({ channel: ChannelId }), Newest),
		/** A channel's runs as their cards have them, the newest thread first. */
		runs: queries(RunCard, {
			of: obj({ channel: ChannelId }),
			one: obj({ channel: ChannelId, root: int() }),
		}),
		/** Adds a message with the run it begins, or neither. A run of a top-level message is its own thread's. */
		begin: method(obj({ message: NewMessage, beginning: Beginning }), Begun),
		beginAgain: method(obj({ ...RUN, cap: int() }), oneOf("begun", "full", "not-waiting")),
		/**
		 * Adds a message with the team it begins, its seats not made yet, or neither. A thread has a run, a team, or none of
		 * the two. Nothing a person or an agent reaches calls this yet.
		 */
		beginTeam: method(obj({ message: NewMessage, beginning: TeamBeginning }), Begun),
		/** The threads whose team isn't over, of every channel. */
		goingTeams: method(obj({}), arr(obj(RUN))),
		/** Adds a person's message with its team told of it, or neither: also the answer to its question, the first alone. */
		tellTeam: method(ToTeam, TeamTold),
		/**
		 * Has a team whose answer wasn't confirmed go on, if its seats still have room. `args`: those of `reopen`.
		 */
		reopenTeam: method(obj({ ...RUN, cap: int(), args: arr(unknown()) }), str()),
		/** A server starts: every team's card says that it isn't compared yet. */
		uncheckTeams: method(),
		/** What readers are told of the teams, the newest thread first. */
		teams: queries(TeamCard, { of: obj({ channel: ChannelId }), one: obj(RUN) }),
		/** What the teams of a thread asked, the newest first. */
		questions: queries(Question, { of: obj(RUN) }),
		/** Does something to the team of a thread (`actOnTeam`); null: there is none. */
		actOnTeam: method(obj({ ...RUN, act: str(), args: arr(unknown()) }), unknown()),
		/** All of a thread's team for its goal now, with its open events (`Team`), for the server alone; null: it has none. */
		team: method(obj(RUN), unknown()),
		/** The seat a session has or had, with its team. */
		seatOf: queries(SeatOf, { of: obj({ session: SessionId }) }),
		/** The wakes that may go out, the oldest first. */
		wakes: queries(WakeReady, { ready: obj({}) }),
		/** Whether a thread's run or team has `session`, or had it. */
		isKnown: method(obj({ session: SessionId }), bool()),
		/** The checks answer `n` says are missing. */
		missingOf: method(obj({ channel: ChannelId, n: int() }), arr(obj({ check: str(), why: str(), seat: str() }))),
		link: method(obj({ ...RUN, session: SessionId })),
		queue: method(obj({ ...RUN, n: int(), whenBusy: oneOf("steer", "followUp") })),
		couldNotStart: method(obj({ ...RUN, reason: str() })),
		/** The messages on their way, live. */
		waiting: queries(obj({ channel: ChannelId, n: int(), session: SessionId }), { all: obj({}) }),
		letter: method(obj({ session: SessionId }), nullable(Waiting)),
		delivered: method(obj({ ...RUN, n: int() })),
		/** Message `n` could not be delivered, for one of `REASONS`: the card says it, or a line in the thread. */
		notDelivered: method(obj({ ...RUN, n: int(), reason: str() })),
		/** Adds a person's follow-up and has it go to the run's session; or says why the run takes none. */
		followUp: method(NewMessage, union([int(), NotTaken])),
		/** The buttons of a thread, the newest message's first. */
		actions: queries(Action, { of: obj(RUN), one: obj({ channel: ChannelId, n: int(), id: str() }) }),
		/** The thread button `id` of message `n` is in; 0: there is no such button. */
		threadOf: method(Button, int()),
		/** Keeps what the agents of a session offer for its next answer, in place of what they did; false: it has no run. */
		offer: method(obj({ session: SessionId, offered: arr(Offer) }), bool()),
		/** Keeps what they say goes on; false: the session has no run. */
		declare: method(obj({ session: SessionId, running: str(), waitingFor: str() }), bool()),
		/** The run of a session, for following it; null: no channel started the session. */
		runOf: method(obj({ session: SessionId }), nullable(FollowedRun)),
		/** The sessions channels started, the newest first: those of runs, and those of teams. */
		origins: queries(Origin, { newest: obj({}) }),
		teamOrigins: queries(Origin, { newest: obj({}) }),
		/** The sessions whose runs are at work, or wait for a person. */
		atWork: method(obj({}), arr(SessionId)),
		/** Writes where a run stands; false: its worker told something newer meanwhile, and nothing was written. */
		stand: method(Stood, bool()),
		/** Writes that a run stopped, since its session is archived. */
		shut: method(obj({ session: SessionId })),
		/**
		 * Writes how a run came to its end and tells its thread, all at once: each of `posts` whose entry is newer than the
		 * newest one told, in order. `answeredUpTo` 0: it did not settle. `takenUp`: the message the agent was found to
		 * have read; 0: none. The buttons offered go to the answer posted last, if it settled, and are dropped else. False: there are newer facts, and nothing was written.
		 */
		conclude: method(
			obj({
				session: SessionId,
				standing: Standing,
				reason: str(),
				told: int(),
				answeredUpTo: int(),
				/** The newest input or step heard since the last end; 0: none. */
				newest: int(),
				takenUp: int(),
				posts: arr(obj({ entry: int(), post: Told })),
			}),
			bool(),
		),
		takeAsTold: method(obj({ session: SessionId, answeredUpTo: int(), newest: int() })),
		/** What a session's worker told last. */
		facts: queries(ToldFacts, { of: obj({ session: SessionId }) }),
		/** Keeps what a session's worker told; answers whether its run is to be looked at. */
		tell: method(obj({ session: SessionId, incarnation: str(), now: WorkerFacts }), bool()),
		/** Says of every run begun before `before`, and left without a message on its way, that it could not start. */
		interrupted: method(obj({ before: EpochMs })),
		/** A session was removed; answers the channels it ran for. */
		forget: method(obj({ session: SessionId }), arr(ChannelId)),
		words: method(obj({ channel: ChannelId, n: int() }), arr(SendPart)),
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
			add: (message, ctx) => self.tx((tx) => addOnce(tx, tables, message), ctx),
			sent: ({ channel, author, request }, ctx) =>
				self.tx(async (tx) => {
					const n = await sentAs(tx, tables, channel, author, request);
					if (n === 0) return null;
					const root = (await tx.get(messages, { channel, n }))?.root ?? 0;
					return { root: root === 0 ? n : root, n };
				}, ctx),
			lookup: (its, ctx) => self.tx((tx) => lookUp(tx, tables, its), ctx),
			older: ({ channel, root, before, limit }, ctx) =>
				self.tx(async (tx) => {
					// by_root, from its end
					const its = inThread(channel, root).where((row) => lt(row.n, before));
					const found = (await tx.page(messages, its, limit)).items;
					const first = root === 0 || root >= before ? undefined : await tx.get(messages, { channel, n: root });
					if (first?.root === 0 && found.length < limit) found.push(first);
					return found.map(shownAtTop);
				}, ctx),
			rootOf: async ({ channel, n }, ctx) => (await messages.get({ channel, n }, ctx))?.root ?? null,
			begin: ({ message, beginning }, ctx) =>
				self.tx(async (tx) => {
					const { channel, root, pressed } = message;
					const sent = await sentAs(tx, tables, channel, message.author, message.request);
					if (sent !== 0) return { kind: "sent", n: sent };
					const thread = root === 0 ? undefined : { channel, root };
					// Decided here, with the write: of two at once the second finds the first one's run.
					if (thread !== undefined && (await tx.get(tables.runs, thread)) !== undefined)
						return { kind: "not", why: "has-run" };
					if (thread !== undefined && (await hasTeam(tx, tables, thread))) return { kind: "not", why: "has-team" };
					if (await isFull(tx, tables, channel, beginning.cap)) return { kind: "not", why: "full" };
					if (!(await isOpen(tx, tables, pressed))) return { kind: "not", why: "pressed" };
					const n = await addMessage(tx, tables, message);
					if (n === 0) return { kind: "not", why: "no-thread" };
					use(tx, tables, pressed, message.author);
					putRun(tx, tables, { channel, root: root === 0 ? n : root, startedWith: n }, beginning);
					return { kind: "begun", n };
				}, ctx),
			beginTeam: ({ message, beginning }, ctx) =>
				self.tx(async (tx) => {
					const { channel, root } = message;
					const sent = await sentAs(tx, tables, channel, message.author, message.request);
					if (sent !== 0) return { kind: "sent", n: sent };
					if (root !== 0 && (await tx.get(tables.runs, { channel, root })) !== undefined)
						return { kind: "not", why: "has-run" };
					if (root !== 0 && (await hasTeam(tx, tables, { channel, root })))
						return { kind: "not", why: "has-team" };
					// All its places or none.
					if (await isFull(tx, tables, channel, beginning.cap, beginning.seats.length))
						return { kind: "not", why: "full" };
					const n = await addMessage(tx, tables, message);
					if (n === 0) return { kind: "not", why: "no-thread" };
					putTeam(tx, tables, { channel, root: root === 0 ? n : root }, n, beginning);
					return { kind: "begun", n };
				}, ctx),
			tellTeam: (its, ctx) => self.tx((tx) => tellTeam(tx, tables, its), ctx),
			reopenTeam: ({ channel, root, cap, args }, ctx) =>
				self.tx(async (tx) => {
					const thread = { channel, root };
					const team = await readTeam(tx, tables, thread, false);
					if (team === undefined) return "over";
					const seats = team.seats.filter(({ retired }) => !retired).length;
					// While it was over its places were anybody's.
					if (await isFull(tx, tables, channel, cap, seats)) return "full";
					const acted = await actOn(tx, tables, thread, "reopen", args);
					const done = (acted?.done ?? {}) as Partial<Refused>;
					return done.refused ?? "";
				}, ctx),
			uncheckTeams: (ctx) => self.tx((tx) => uncheck(tx, tables), ctx).then(none),
			teams: self.queries(
				tables.teamCards,
				{ map: ({ card }) => card as TeamCard, reads: ["card"] },
				{
					// The key, from its end.
					of: ({ channel }: { channel: ChannelId }) =>
						query(TeamCards)
							.where((row) => eq(row.channel, channel))
							.orderBy((row) => row.root, "desc"),
					one: ({ channel, root }: { channel: ChannelId; root: number }) =>
						query(TeamCards).where((row) => and(eq(row.channel, channel), eq(row.root, root))),
				},
			),
			questions: self.queries(
				tables.teamQuestions,
				{
					map: ({ goal, id, n, text, recommendation, options, state, answeredBy, option, answer }) => ({
						goal,
						id,
						n,
						text,
						recommendation,
						options,
						// Written by the rules alone.
						state: state as Question["state"],
						answeredBy,
						option,
						answer,
					}),
					reads: [
						"goal",
						"id",
						"n",
						"text",
						"recommendation",
						"options",
						"state",
						"answeredBy",
						"option",
						"answer",
					],
				},
				{
					of: ({ channel, root }: { channel: ChannelId; root: number }) =>
						query(TeamQuestions)
							.where((row) => and(eq(row.channel, channel), eq(row.root, root)))
							.orderBy((row) => row.goal, "desc")
							.orderBy((row) => row.id, "desc"),
				},
			),
			goingTeams: (_args, ctx) => self.tx((tx) => goingTeams(tx, tables), ctx),
			actOnTeam: ({ act, args, ...thread }, ctx) => self.tx((tx) => doOnTeam(tx, tables, thread, act, args), ctx),
			team: (thread, ctx) => self.tx(async (tx) => (await readTeam(tx, tables, thread, true)) ?? null, ctx),
			seatOf: self.queries(
				tables.teamSeats,
				{
					map: ({ channel, root, role, setup, retired, heardUpTo, readyOn }) => ({
						channel,
						root,
						role,
						setup,
						retired,
						heardUpTo,
						readyOn,
					}),
					// Not what its worker tells all the time, which would have it told of its own words.
					reads: ["channel", "root", "role", "setup", "retired", "heardUpTo", "readyOn"],
				},
				{
					// by_session
					of: ({ session }: { session: SessionId }) => query(TeamSeats).where((row) => eq(row.session, session)),
				},
			),
			wakes: self.queries(
				tables.teamWakes,
				{
					map: ({ channel, root, goal, work, attempt }) => ({ channel, root, goal, work, attempt }),
					reads: ["channel", "root", "goal", "work", "attempt"],
				},
				{
					// by_state
					ready: (_args: Record<string, never>) =>
						query(TeamWakes)
							.where((row) => eq(row.state, "ready"))
							.orderBy((row) => row.at, "asc"),
				},
			),
			isKnown: ({ session }, ctx) =>
				self.tx(async (tx) => {
					// by_session
					const run = await tx.page(
						tables.runs,
						query(Runs).where((row) => eq(row.session, session)),
						1,
					);
					return run.items.length > 0 || (await threadsOf(tx, tables, session)).length > 0;
				}, ctx),
			missingOf: ({ channel, n }, ctx) =>
				self.tx(async (tx) => {
					const found: { check: string; why: string; seat: string }[] = [];
					const its = query(MissingChecks).where((row) => and(eq(row.channel, channel), eq(row.n, n)));
					for await (const { check, why, seat } of tx.rows(tables.missingChecks, its))
						found.push({ check, why, seat });
					return found;
				}, ctx),
			beginAgain: (run, ctx) => self.tx((tx) => beginAgain(tx, tables, run), ctx),
			link: (run, ctx) => self.tx((tx) => linkSession(tx, tables, run), ctx).then(none),
			queue: (run, ctx) => self.tx((tx) => queue(tx, tables, run), ctx).then(none),
			couldNotStart: (run, ctx) => self.tx((tx) => couldNotStart(tx, tables, run), ctx).then(none),
			waiting: self.queries(
				tables.outbox,
				{ map: ({ channel, n, session }) => ({ channel, n, session }), reads: ["channel", "n", "session"] },
				// by_state
				{ all: (_args: Record<string, never>) => query(Outbox).where((row) => eq(row.state, "waiting")) },
			),
			letter: ({ session }, ctx) => self.tx((tx) => firstWaiting(tx, tables, session), ctx),
			delivered: (message, ctx) => self.tx((tx) => delivered(tx, tables, message), ctx).then(none),
			notDelivered: (message, ctx) =>
				self.tx(async (tx) => {
					const { channel, root, n, reason } = message;
					const name = await notDelivered(tx, tables, message);
					if (name === undefined) return null;
					await addMessage(tx, tables, { channel, root, ...lineOf({ about: "undelivered", reason, n, name }) });
					return null;
				}, ctx),
			followUp: (message, ctx) =>
				self.tx(async (tx) => {
					const { channel, root, author, pressed } = message;
					const sent = await sentAs(tx, tables, channel, author, message.request);
					if (sent !== 0) return sent;
					const run = await tx.get(tables.runs, { channel, root });
					if (run === undefined || run.standing === "gone" || author.kind !== "person") return "gone";
					if (run.standing === "could-not-start") return "not-started";
					if (!(await isOpen(tx, tables, pressed))) return "pressed";
					const n = await addMessage(tx, tables, message);
					if (n === 0) return "gone";
					await followUp(tx, tables, run, { n, author: { person: author.person, name: author.name } });
					// After it: with the work going on, the buttons left expire.
					use(tx, tables, pressed, author);
					return n;
				}, ctx),
			actions: self.queries(
				tables.actions,
				{ map: actionOf, reads: ACTION },
				{
					// by_root
					of: ({ channel, root }: { channel: ChannelId; root: number }) =>
						query(Actions)
							.where((row) => and(eq(row.channel, channel), eq(row.root, root)))
							.orderBy((row) => row.n, "desc"),
					// The key.
					one: ({ channel, n, id }: Button) =>
						query(Actions).where((row) => and(eq(row.channel, channel), eq(row.n, n), eq(row.id, id))),
				},
			),
			threadOf: async (button, ctx) => (await tables.actions.get(button, ctx))?.root ?? 0,
			offer: ({ session, offered }, ctx) => self.tx((tx) => offer(tx, tables, session, { offered }), ctx),
			declare: ({ session, running, waitingFor }, ctx) =>
				self.tx((tx) => offer(tx, tables, session, { declared: { running, waitingFor } }), ctx),
			runOf: ({ session }, ctx) =>
				self.tx(async (tx) => {
					const run = await runOf(tx, tables, session);
					if (run === undefined) return null;
					const { channel, root, standing, reason } = run;
					const { startedWith, asked, posted, settledUpTo, handleName } = run;
					return {
						channel,
						root,
						standing: standing as Standing,
						reason,
						startedWith,
						asked,
						posted,
						settledUpTo,
						handleName,
					};
				}, ctx),
			origins: self.queries(
				tables.runs,
				{
					map: ({ session, channel, root }) => ({ session, channel, root }),
					reads: ["session", "channel", "root"],
				},
				{
					// by_session, from its end: a session's id rises with the time it was made. "" is a run without one yet.
					newest: (_args: Record<string, never>) =>
						query(Runs)
							.where((row) => and(gt(row.session, "" as SessionId), ne(row.standing, "gone")))
							.orderBy((row) => row.session, "desc"),
				},
			),
			teamOrigins: self.queries(
				tables.teamSeats,
				{
					map: ({ session, channel, root }) => ({ session, channel, root }),
					reads: ["session", "channel", "root"],
				},
				{
					// by_session, from its end, as those of runs: also of who sat there before.
					newest: (_args: Record<string, never>) =>
						query(TeamSeats)
							.where((row) => and(gt(row.session, "" as SessionId), ne(row.setup, "gone")))
							.orderBy((row) => row.session, "desc"),
				},
			),
			atWork: async (_args, ctx) => {
				const found: SessionId[] = [];
				// by_standing
				for (const standing of ["working", "needs-you"] satisfies Standing[])
					for await (const { session } of tables.runs.rows(
						query(Runs).where((row) => eq(row.standing, standing)),
						ctx,
					))
						found.push(session);
				return found;
			},
			stand: (stood, ctx) => self.tx((tx) => stand(tx, tables, stood), ctx),
			shut: ({ session }, ctx) => self.tx((tx) => shut(tx, tables, session), ctx).then(none),
			conclude: ({ answeredUpTo, newest, takenUp, posts, ...stood }, ctx) =>
				self.tx(async (tx) => {
					const run = await runToStand(tx, tables, stood);
					if (run === "newer") return false;
					if (run === "other") return true;
					const { channel, root } = run;
					let { posted } = run;
					// It went on, whether or not anybody saw it work: what its agent offered and declared before is past.
					const wasOver = isOver(run.standing);
					if (newest !== 0) await expire(tx, tables, run);
					let answer = 0;
					for (const { entry, post } of posts) {
						if (entry <= posted) continue;
						const n = await addMessage(tx, tables, { channel, root, ...post });
						if (post.answer !== null) answer = n;
						posted = entry;
					}
					if (stood.standing === "settled" && answer !== 0) attach(tx, tables, run, answer);
					const past = stood.standing !== "settled" || (wasOver && newest !== 0);
					tx.update(
						tables.runs,
						{ channel, root },
						{
							...standsNow(run, stood),
							posted: posted === 0 ? -1 : posted,
							settledUpTo: answeredUpTo === 0 ? run.settledUpTo : answeredUpTo,
							asked: run.asked === takenUp ? 0 : run.asked,
							offered: [],
							...(past ? { declared: NOTHING } : {}),
						},
					);
					return true;
				}, ctx),
			takeAsTold: (told, ctx) => self.tx((tx) => takeAsTold(tx, tables, told), ctx).then(none),
			facts: self.queries(
				tables.facts,
				{ map: toldFacts, reads: ["active", "wakeAt", "open", "at", "incarnation", "told"] },
				// The key.
				{ of: ({ session }: { session: SessionId }) => query(Facts).where((row) => eq(row.session, session)) },
			),
			tell: (told, ctx) => self.tx((tx) => tell(tx, tables, told), ctx),
			interrupted: ({ before }, ctx) => self.tx((tx) => interrupted(tx, tables, before), ctx).then(none),
			forget: ({ session }, ctx) => self.tx((tx) => forget(tx, tables, session), ctx),
			words: async ({ channel, n }, ctx) =>
				((await messages.get({ channel, n }, ctx))?.parts ?? []) as Message["parts"],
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

const none = () => null;

function toldFacts({ wakeAt, ...told }: Omit<RowOf<ColumnsOf<typeof Facts>>, "session">): ToldFacts {
	return { ...told, wakeAt: wakeAt === 0 ? null : wakeAt };
}

/** As `addMessage`; one its author sent before answers the number it has. */
async function addOnce(tx: Tx, tables: Tables, message: Static<typeof NewMessage>): Promise<number> {
	const sent = await sentAs(tx, tables, message.channel, message.author, message.request);
	return sent !== 0 ? sent : addMessage(tx, tables, message);
}

/** What a thread's team is told or does, and what of it the thread gets in the same transaction. */
async function doOnTeam(
	tx: Tx,
	tables: Tables,
	thread: Thread,
	act: string,
	args: readonly unknown[],
): Promise<unknown> {
	const acted = await actOn(tx, tables, thread, act, args);
	if (acted === undefined) return null;
	const { team, done } = acted;
	if (act === "bySeat" && args[3] === "ask" && !("refused" in (done as object))) {
		// The question is a message of the thread, in the transaction that asks it.
		const { id } = done as { readonly id: number };
		const n = await addMessage(tx, tables, { ...(args[4] as { readonly post: Told }).post, ...thread });
		tx.update(tables.teamQuestions, { ...thread, goal: team.team.goal, id }, { n });
		return { id, n };
	}
	const { state, missing } = (done ?? {}) as ReturnType<typeof answered>;
	if (act !== "bySeat" || args[3] !== "answered" || state !== "posted" || missing === undefined) return done ?? null;
	// The one time it says so with what is missing: its answer goes with it, and the checks with that.
	const { post } = args[4] as { readonly post: Told };
	const n = await addMessage(tx, tables, { ...post, ...thread });
	tx.update(tables.teams, thread, { answer: n });
	tx.put(tables.teamCards, { ...thread, card: { ...teamCardOf(team), answerAt: n } });
	for (const [at, each] of missing.entries())
		tx.put(tables.missingChecks, { channel: thread.channel, n, at, ...each });
	return { state, n, team: team.team.outcome };
}

/** Adds a person's message to a team's thread and hands it to the team, or neither; and why not. */
async function tellTeam(
	tx: Tx,
	tables: Tables,
	{ message, goal, answers }: Static<typeof ToTeam>,
): Promise<Static<typeof TeamTold>> {
	const { channel, root, author } = message;
	const sent = await sentAs(tx, tables, channel, author, message.request);
	if (sent !== 0) return { kind: "sent", n: sent };
	const team = await readTeam(tx, tables, { channel, root }, false);
	if (team === undefined || author.kind !== "person") return { kind: "not", why: "no-team", who: "" };
	const no = deaf(team, goal, answers);
	if (no !== undefined) return { kind: "not", why: no.refused, who: no.who };
	const n = await addMessage(tx, tables, message);
	const by = { person: author.person, name: author.name };
	await actOn(tx, tables, { channel, root }, "said", [by, n, "", answers]);
	return { kind: "told", n };
}

/** Does `act` to the team of `thread`, typed by what may be done (`team-rules.ts`). */
export const actOnTeam = <A extends keyof TeamActs>(
	store: Reference<typeof ChannelStore>,
	thread: Thread,
	act: A,
	args: ActArgs<A>,
	ctx: Context,
) => store.actOnTeam({ ...thread, act, args: [...args] }, ctx) as Promise<ReturnType<TeamActs[A]> | null>;

/** Adds `message` with the channel's next number, and answers it; 0: it is a reply and its thread isn't there. */
async function addMessage(
	tx: Tx,
	tables: Tables,
	{ channel, root, author, kind, parts, audience, answer, pressed, request }: Static<typeof NewMessage>,
): Promise<number> {
	const { messages } = tables;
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
	let n = (last.items[0]?.n ?? 0) + 1;
	// A query doesn't see what its own transaction wrote, a `get` does: an answer and a line may come together.
	while ((await tx.get(messages, { channel, n })) !== undefined) n++;
	const never = 0 as EpochMs;
	tx.put(messages, {
		channel,
		n,
		root,
		author,
		// An agent wrote the words of a button.
		kind: pressed === undefined ? kind : "pressed",
		parts,
		audience,
		at: epochNow(),
		editedAt: never,
		deletedAt: never,
		answer,
		replies: 0,
	});
	if (first !== undefined) tx.update(messages, { channel, n: root }, { replies: first.replies + 1 });
	keepSent(tx, tables, channel, author, request, n);
	return n;
}

/** Every table, opened by their one owner. */
export function openTables(self: Pick<StoreSelf<PiRoamPrincipal>, "table">) {
	return {
		messages: self.table(Messages),
		actions: self.table(Actions),
		runs: self.table(Runs),
		outbox: self.table(Outbox),
		facts: self.table(Facts),
		teams: self.table(Teams),
		teamSeats: self.table(TeamSeats),
		teamWorks: self.table(TeamWorks),
		teamTexts: self.table(TeamTexts),
		teamWakes: self.table(TeamWakes),
		teamEvents: self.table(TeamEvents),
		teamQuestions: self.table(TeamQuestions),
		teamSaid: self.table(TeamSaid),
		teamCards: self.table(TeamCards),
		missingChecks: self.table(MissingChecks),
		sends: self.table(Sends),
	};
}

/** Removes all there is of `channel` in `tables`. */
export async function clearChannel(tx: Tx, tables: Tables, channel: ChannelId): Promise<null> {
	const { messages, actions, runs, outbox, facts } = tables;
	// Facts name their session alone: read which are this channel's before its runs go.
	const ofChannel = query(Runs).where((row) => eq(row.channel, channel));
	const sessions: SessionId[] = [];
	for await (const { session } of tx.rows(runs, ofChannel)) sessions.push(session);
	for (const session of sessions) tx.delete(facts, { session });
	tx.deleteWhere(messages, (row) => eq(row.channel, channel));
	tx.deleteWhere(actions, (row) => eq(row.channel, channel));
	tx.deleteWhere(runs, (row) => eq(row.channel, channel));
	tx.deleteWhere(outbox, (row) => eq(row.channel, channel));
	clearTeams(tx, tables, channel);
	return null;
}

/** The messages right under `root` (0: the top level) in `channel`, newest first. */
function inThread(channel: ChannelId, root: number) {
	return query(Messages)
		.where((row) => and(eq(row.channel, channel), eq(row.root, root)))
		.orderBy((row) => row.n, "desc");
}

/** `notice` as the parts of a message: a column of its own would need a new version of the table. */
export function noticeParts(notice: Notice): string[] {
	const { about, reason } = notice;
	return about === "undelivered" ? [about, reason, String(notice.n), notice.name] : [about, reason];
}

function noticeIn([about, reason, n, name]: readonly unknown[]): Notice {
	// Written by `noticeParts` alone.
	return (about === "undelivered" ? { about, reason, n: Number(n), name } : { about, reason }) as Notice;
}

/** A stored message as the contract has it: this plugin alone writes one, checked by the contract's own schemas. */
function shown(row: Pick<MessageRow, (typeof SHOWN)[number]>) {
	const { n, root, author, audience, at, answer } = row;
	const cut = row.kind === "cut-answer";
	const notice = row.kind === "notice" ? noticeIn(row.parts) : null;
	const pressed = row.kind === "pressed";
	const kind = cut ? "answer" : pressed ? "said" : row.kind;
	const parts = notice === null ? row.parts : [];
	return { n, root, author, kind, parts, audience, at, answer, cut, notice, pressed } as Message;
}

function shownAtTop(row: Pick<MessageRow, (typeof SHOWN)[number] | "replies">): TopMessage {
	return { ...shown(row), replies: row.replies };
}
