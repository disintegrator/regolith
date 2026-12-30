// The writes of a thread's run and what goes with it, each a step of one transaction of the store. A write to a run that
// is gone changes nothing: a channel deleted meanwhile gets no rows back.
import {
	and,
	arr,
	bool,
	eq,
	EpochMs,
	epochNow,
	gt,
	int,
	lit,
	lt,
	obj,
	oneOf,
	or,
	query,
	type RowOf,
	type ColumnsOf,
	type PersonId,
	type SessionId,
	type Static,
	str,
	type Tx,
	union,
} from "@earendil-works/pi-roam/v1";
import { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { Author, type ChannelId, type RunCard, type Standing } from "./contract.ts";
import type { WorkerFacts } from "./own.ts";
import { expire, NOTHING } from "./action-rows.ts";
import { type MessageRow, Messages, Outbox, Runs } from "./tables.ts";
import type { openTables } from "./store.ts";
import { actOn, placesOfTeams, threadsOf } from "./team-rows.ts";

export type Tables = ReturnType<typeof openTables>;
export type RunRow = RowOf<ColumnsOf<typeof Runs>>;

/** The standings that take a place under the channel's cap. */
const GOING = ["starting", "working", "needs-you"] as const satisfies Standing[];

const NONE = 0 as EpochMs;

/** What a run is begun with. */
export const Beginning = obj({
	handle: str(),
	handleName: str(),
	startedBy: obj({ person: str(), name: str() }),
	cap: int(),
});
export type Beginning = Static<typeof Beginning>;

/**
 * Why a run wasn't begun: the thread isn't there, has a run already, too many are going in the channel, or the button that
 * asks for it isn't open any more. `has-team`: a team does the thread's work, or did.
 */
export const NotBegun = oneOf("no-thread", "has-run", "has-team", "full", "pressed");
export type NotBegun = Static<typeof NotBegun>;
export const Begun = union([
	obj({ kind: lit("begun"), n: int() }),
	/** Its message was stored as `n` before: the same post, sent again. */
	obj({ kind: lit("sent"), n: int() }),
	obj({ kind: lit("not"), why: NotBegun }),
]);

/** Whether `more` runs or seats of a team are too many for `channel`, beside those that take a place there. */
export async function isFull(tx: Tx, tables: Tables, channel: ChannelId, cap: number, more = 1): Promise<boolean> {
	const { runs } = tables;
	let going = await placesOfTeams(tx, tables, channel);
	for (const standing of GOING) {
		// by_standing
		const { items } = await tx.page(
			runs,
			query(Runs).where((row) => and(eq(row.standing, standing), eq(row.channel, channel))),
			cap,
		);
		going += items.length;
	}
	return going + more > cap;
}

/** Puts the run of the thread `root`, which message `startedWith` begins. */
export function putRun(
	tx: Tx,
	{ runs }: Tables,
	{ channel, root, startedWith }: { channel: ChannelId; root: number; startedWith: number },
	{ handle, handleName, startedBy }: Omit<Beginning, "cap">,
): void {
	const now = epochNow();
	tx.put(runs, {
		channel,
		root,
		session: "" as SessionId,
		handle,
		handleName,
		startedWith,
		startedBy,
		startedAt: now,
		standing: "starting",
		reason: "",
		since: now,
		asked: 0,
		posted: 0,
		settledUpTo: 0,
		heardUpTo: 0,
		declared: { running: "", waitingFor: "" },
		offered: [],
	});
}

/** Whether the run could not start and may begin again now: then it is `starting`. */
export async function beginAgain(
	tx: Tx,
	tables: Tables,
	{ channel, root, cap }: { channel: ChannelId; root: number; cap: number },
): Promise<"begun" | "full" | "not-waiting"> {
	const run = await tx.get(tables.runs, { channel, root });
	if (run?.standing !== "could-not-start") return "not-waiting";
	if (await isFull(tx, tables, channel, cap)) return "full";
	// One that failed to be delivered would be taken for this try's failure.
	tx.delete(tables.outbox, { channel, n: run.startedWith });
	tx.update(tables.runs, { channel, root }, { standing: "starting", reason: "", since: epochNow() });
	return "begun";
}

/** Keeps the session made for the run, and has its worker followed. */
export async function linkSession(
	tx: Tx,
	{ runs, facts }: Tables,
	{ channel, root, session }: { channel: ChannelId; root: number; session: SessionId },
): Promise<void> {
	if ((await tx.get(runs, { channel, root })) === undefined) return;
	tx.update(runs, { channel, root }, { session });
	tx.put(facts, { session, active: false, wakeAt: NONE, open: [], at: NONE, incarnation: "", told: 0 });
}

/** Puts message `n` of the run's thread on its way to the session. */
export async function queue(
	tx: Tx,
	{ runs, outbox }: Tables,
	{ channel, root, n, whenBusy }: { channel: ChannelId; root: number; n: number; whenBusy: string },
): Promise<void> {
	const run = await tx.get(runs, { channel, root });
	if (run === undefined || run.session === "") return;
	// Follow-ups may have come while the session was made.
	tx.update(runs, { channel, root }, { asked: Math.max(run.asked, n) });
	putLetter(tx, outbox, { channel, n, session: run.session, author: run.startedBy, whenBusy, state: "waiting" });
}

/**
 * `waiting`: to be delivered now. `held`: a follow-up of a run that hasn't started, which goes after the message that
 * starts it. `failed`: the message that was to start a run that could not start.
 */
type LetterState = "waiting" | "held" | "failed";

function putLetter(
	tx: Tx,
	outbox: Tables["outbox"],
	letter: Pick<RowOf<ColumnsOf<typeof Outbox>>, "channel" | "n" | "session" | "author" | "whenBusy"> & {
		readonly state: LetterState;
	},
): void {
	tx.put(outbox, { ...letter, tries: 0, error: "" });
}

/** The letters of `session` in `state`, in the order of their messages. */
async function lettersOf(tx: Tx, { outbox }: Tables, session: SessionId, state: LetterState) {
	const found: RowOf<ColumnsOf<typeof Outbox>>[] = [];
	// by_session
	for await (const letter of tx.rows(
		outbox,
		query(Outbox).where((row) => eq(row.session, session)),
	))
		if (letter.state === state) found.push(letter);
	return found;
}

/** Why a follow-up isn't stored: its session is gone, the work never started, or its button isn't open any more. */
export const NotTaken = oneOf("gone", "not-started", "pressed");
export type NotTaken = Static<typeof NotTaken>;

/**
 * Has message `n`, just stored by `author` in the run's thread, go to its session. The run is at work from here on: its
 * card would else say that a message waits that is on its way.
 */
export async function followUp(
	tx: Tx,
	tables: Tables,
	run: RunRow,
	{ n, author }: { n: number; author: { person: string; name: string } },
): Promise<void> {
	const { runs, outbox } = tables;
	const { channel, root, session, standing } = run;
	const starting = standing === "starting";
	// Of a run that ended before answers were posted: what its session said before this message is old.
	const from = isUntold(run) ? { settledUpTo: -n } : {};
	putLetter(tx, outbox, { channel, n, session, author, whenBusy: "steer", state: starting ? "held" : "waiting" });
	const again = isOver(standing) ? await worksAgain(tx, tables, run) : {};
	tx.update(runs, { channel, root }, { asked: n, ...again, ...from });
}

/** Whether a run came to its end, for now. */
export function isOver(standing: string): boolean {
	return standing === "settled" || standing === "failed" || standing === "stopped";
}

/** What the row says as a run that was over works again. The buttons on its answers expire. */
export async function worksAgain(tx: Tx, tables: Tables, run: RunRow) {
	await expire(tx, tables, run);
	const reason = reasonOf({ questions: 0, wakesAt: null });
	return { standing: "working", reason, since: epochNow(), declared: NOTHING, offered: [] };
}

/** Message `n` is in front of the agent, with the thread before it. */
export async function delivered(
	tx: Tx,
	tables: Tables,
	{ channel, root, n }: { channel: ChannelId; root: number; n: number },
): Promise<void> {
	const { runs, outbox } = tables;
	const run = await tx.get(runs, { channel, root });
	// One that could not start has: the try that failed to say so had placed the message.
	const waited = run?.standing === "starting" || run?.standing === "could-not-start";
	const held = run !== undefined && waited ? await lettersOf(tx, tables, run.session, "held") : [];
	tx.delete(outbox, { channel, n });
	if (run === undefined) return;
	for (const letter of held) tx.update(outbox, { channel, n: letter.n }, { state: "waiting" });
	const started = waited ? { standing: "working", reason: "", since: epochNow() } : {};
	tx.update(runs, { channel, root }, { heardUpTo: Math.max(run.heardUpTo, n), ...started });
}

/**
 * Message `n` could not be delivered. A run it was to start could not start, and says so on its card. A follow-up is
 * asked of nobody any more; answers its author, for the thread to be told.
 */
export async function notDelivered(
	tx: Tx,
	tables: Tables,
	{ channel, root, n, reason }: { channel: ChannelId; root: number; n: number; reason: string },
): Promise<string | undefined> {
	const { runs, outbox } = tables;
	const run = await tx.get(runs, { channel, root });
	const letter = await tx.get(outbox, { channel, n });
	if (run === undefined || letter === undefined) return undefined;
	if (run.startedWith === n) {
		tx.update(outbox, { channel, n }, { state: "failed", error: reason });
		if (run.standing === "starting")
			tx.update(runs, { channel, root }, { standing: "could-not-start", reason, since: epochNow() });
		return undefined;
	}
	tx.delete(outbox, { channel, n });
	if (run.asked === n) tx.update(runs, { channel, root }, { asked: 0 });
	if (run.settledUpTo === -n) {
		// What is to be read began with it. Now with the next one; or the run is as one that ended before anyone looked.
		const next = (await lettersOf(tx, tables, run.session, "waiting")).find((each) => each.n !== n);
		const mark = next === undefined ? { settledUpTo: 0, standing: "settled", reason: "" } : { settledUpTo: -next.n };
		tx.update(runs, { channel, root }, mark);
	}
	return letter.author.name;
}

/** The run could not start, unless it did meanwhile. */
export async function couldNotStart(
	tx: Tx,
	{ runs, outbox }: Tables,
	{ channel, root, reason }: { channel: ChannelId; root: number; reason: string },
): Promise<void> {
	const run = await tx.get(runs, { channel, root });
	if (run?.standing !== "starting") return;
	// Its message is on its way after all: what becomes of that decides.
	if ((await tx.get(outbox, { channel, n: run.startedWith })) !== undefined) return;
	tx.update(runs, { channel, root }, { standing: "could-not-start", reason, since: epochNow() });
}

/** The runs begun before `before` whose call ended without a message on its way: they could not start. */
export async function interrupted(tx: Tx, tables: Tables, before: EpochMs): Promise<void> {
	// by_standing
	const starting = query(Runs).where((row) => eq(row.standing, "starting"));
	const found: RunRow[] = [];
	for await (const run of tx.rows(tables.runs, starting)) if (run.since < before) found.push(run);
	for (const { channel, root } of found) await couldNotStart(tx, tables, { channel, root, reason: "interrupted" });
}

/** What following a session needs of its run. */
export const FollowedRun = obj({
	channel: str<ChannelId>(),
	root: int(),
	standing: str<Standing>(),
	reason: str(),
	startedWith: int(),
	asked: int(),
	/** The entry its thread was told of last; 0: nobody looked for any yet; -1: somebody did, and found none. */
	posted: int(),
	/** The newest answer read; below 0: only what follows message `-settledUpTo` is read. */
	settledUpTo: int(),
	handleName: str(),
});
export type FollowedRun = Static<typeof FollowedRun>;

/** The run of `session`: a session has one, or none. */
export async function runOf(tx: Tx, { runs }: Tables, session: SessionId): Promise<RunRow | undefined> {
	// by_session
	return (
		await tx.page(
			runs,
			query(Runs).where((row) => eq(row.session, session)),
			1,
		)
	).items[0];
}

/** Where a session's run stands, as what is known of the session says, by the `told`th facts of its worker. */
export const Stood = obj({ session: str<SessionId>(), standing: str<Standing>(), reason: str(), told: int() });
export type Stood = Static<typeof Stood>;

/**
 * The run of `session`, if the `told`th facts of its worker may say where it stands. `newer`: its worker told something
 * since. `other`: something else says it: it hasn't started, its session is gone, or a message is on its way, whose
 * delivery has the session followed anew.
 */
export async function runToStand(
	tx: Tx,
	tables: Tables,
	{ session, told }: Pick<Stood, "session" | "told">,
): Promise<RunRow | "newer" | "other"> {
	const run = await runOf(tx, tables, session);
	const { standing } = run ?? {};
	if (run === undefined || standing === "starting" || standing === "could-not-start" || standing === "gone")
		return "other";
	if ((await lettersOf(tx, tables, session, "waiting")).length > 0) return "other";
	return ((await tx.get(tables.facts, { session }))?.told ?? 0) === told ? run : "newer";
}

/** Writes where the run stands; false: there are newer facts, and nothing was written. */
export async function stand(tx: Tx, tables: Tables, stood: Stood): Promise<boolean> {
	const run = await runToStand(tx, tables, stood);
	if (run === "newer") return false;
	if (run === "other") return true;
	const again = isOver(run.standing) && !isOver(stood.standing) ? await worksAgain(tx, tables, run) : {};
	tx.update(tables.runs, { channel: run.channel, root: run.root }, { ...again, ...standsNow(run, stood) });
	return true;
}

/** What the row says as the run stands as `stood`: since when is as it was, where the standing is. */
export function standsNow(run: RunRow, { standing, reason }: Pick<Stood, "standing" | "reason">) {
	return { standing, reason, since: run.standing === standing ? run.since : epochNow() };
}

/** Whether a run came to its end and nobody looked yet what its session said: it did before answers were posted. */
export function isUntold(run: Pick<RunRow, "standing" | "reason" | "posted" | "settledUpTo">): boolean {
	const { standing, reason, posted, settledUpTo } = run;
	// An archive stops a run in its midst.
	const archived = standing === "stopped" && reason === "archived";
	return isOver(standing) && !archived && posted === 0 && settledUpTo === 0;
}

/**
 * Takes what a session has said so far as told to its thread. For a run that came to its end before answers were
 * posted: the next look at it would post an old one out of the blue.
 */
export async function takeAsTold(
	tx: Tx,
	tables: Tables,
	{ session, answeredUpTo, newest }: { session: SessionId; answeredUpTo: number; newest: number },
): Promise<void> {
	const run = await runOf(tx, tables, session);
	if (run === undefined || !isUntold(run)) return;
	tx.update(tables.runs, { channel: run.channel, root: run.root }, { posted: newest, settledUpTo: answeredUpTo });
}

/** The session is archived: its run stands still, whatever its worker told last. */
export async function shut(tx: Tx, tables: Tables, session: SessionId): Promise<void> {
	const run = await runOf(tx, tables, session);
	if (run?.standing !== "working" && run?.standing !== "needs-you") return;
	const { channel, root } = run;
	tx.update(tables.runs, { channel, root }, { standing: "stopped", reason: "archived", since: epochNow() });
}

/**
 * Keeps what the session's worker told; answers whether its run is to be looked at. Not for a session no channel
 * started, and not for a worker that only started: whoever reads the session starts one, so a run looked at for that
 * would be read, and looked at, without end.
 */
export async function tell(
	tx: Tx,
	tables: Tables,
	{ session, incarnation, now }: { session: SessionId; incarnation: string; now: WorkerFacts },
): Promise<boolean> {
	const { worked, ...told } = now;
	const row = await tx.get(tables.facts, { session });
	if (row === undefined) return false;
	const wakeAt = told.wakeAt ?? NONE;
	const run = await runOf(tx, tables, session);
	const same =
		row.told > 0 && !row.active && row.wakeAt === wakeAt && JSON.stringify(row.open) === JSON.stringify(told.open);
	const going = GOING.some((standing) => standing === run?.standing);
	// Set to work since the last word: that one was of before.
	const behind = going && run !== undefined && row.at < run.since;
	if (!worked && same && !behind)
		// Its session was restored: nobody followed it while it was archived.
		return run?.standing === "stopped" && run.reason === "archived";
	tx.update(tables.facts, { session }, { ...told, wakeAt, incarnation, told: row.told + 1 });
	return true;
}

/** The session was removed: its run says so, and nothing else of it stays. Answers the channels told. */
export async function forget(tx: Tx, tables: Tables, session: SessionId): Promise<ChannelId[]> {
	const { runs, outbox, facts } = tables;
	const channels: ChannelId[] = [];
	// by_session, both
	for await (const run of tx.rows(
		runs,
		query(Runs).where((row) => eq(row.session, session)),
	)) {
		const { channel, root } = run;
		await expire(tx, tables, run);
		channels.push(channel);
		tx.update(runs, { channel, root }, { standing: "gone", reason: "", since: epochNow() });
	}
	for await (const { channel, n } of tx.rows(
		outbox,
		query(Outbox).where((row) => eq(row.session, session)),
	))
		tx.delete(outbox, { channel, n });
	tx.delete(facts, { session });
	for (const thread of await threadsOf(tx, tables, session)) {
		await actOn(tx, tables, thread, "sessionGone", [session]);
		channels.push(thread.channel);
	}
	return channels;
}

/** What a card adds to `working` and `needs-you`: how many questions are open, and until when Pi itself waits. */
export type Added = { readonly questions: number; readonly wakesAt: EpochMs | null };

/** `added` as such a run's `reason`, which has no other: a column of its own would need a new version of the table. */
export function reasonOf({ questions, wakesAt }: Added): string {
	return `${questions} ${wakesAt ?? 0}`;
}

function addedIn(reason: string): Added {
	const [questions = 0, wakesAt = 0] = reason.split(" ").map(Number);
	return { questions, wakesAt: wakesAt === 0 ? null : (wakesAt as EpochMs) };
}

export const CARD = [
	"root",
	"session",
	"handle",
	"handleName",
	"startedWith",
	"startedBy",
	"standing",
	"reason",
	"since",
	"asked",
	"declared",
] as const satisfies (keyof RunRow)[];

/** A run as its card has it. Only this plugin writes one, with the contract's own standings. */
export function cardOf(run: Pick<RunRow, (typeof CARD)[number]>): RunCard {
	const standing = run.standing as Standing;
	const going = standing === "working" || standing === "needs-you";
	return {
		root: run.root,
		session: run.session === "" ? null : run.session,
		handle: { handle: run.handle, name: run.handleName },
		startedWith: run.startedWith,
		startedBy: run.startedBy as RunCard["startedBy"],
		standing,
		since: run.since,
		reason: going ? "" : run.reason,
		...addedIn(going ? run.reason : ""),
		waiting: isOver(standing) && run.asked !== 0,
		declared: run.declared,
	};
}

/** The most messages of a thread an agent is given before the one it is asked. */
const DIGEST_MAX = 100;

const InThread = obj({ n: int(), author: Author, parts: arr(SendPart), pressed: bool() });

/** A message on its way, with the thread before it that its session hasn't heard. */
export const Waiting = obj({
	channel: str<ChannelId>(),
	n: int(),
	root: int(),
	session: str<SessionId>(),
	author: obj({ person: str<PersonId>(), name: str() }),
	whenBusy: oneOf("steer", "followUp"),
	parts: arr(SendPart),
	/** Whether its author pressed a button: an agent wrote the words. */
	pressed: bool(),
	/** The newest of them, oldest first, and how many more there are. */
	before: arr(InThread),
	earlier: int(),
});
export type Waiting = Static<typeof Waiting>;

/** The first message on its way to `session`; null: there is none. One at a time, for each says what the next needn't. */
export async function firstWaiting(tx: Tx, tables: Tables, session: SessionId): Promise<Waiting | null> {
	const { messages, runs } = tables;
	const [row] = await lettersOf(tx, tables, session, "waiting");
	if (row === undefined) return null;
	const { channel, n } = row;
	const message = await tx.get(messages, { channel, n });
	if (message === undefined) return null;
	const root = message.root === 0 ? n : message.root;
	const run = await tx.get(runs, { channel, root });
	if (run === undefined) return null;
	const isOwn = ({ author }: Pick<MessageRow, "author">) => author.kind === "agent" && author.session === row.session;
	// by_root, from its end; the thread's first message is not under itself.
	const unheard = query(Messages).where((each) =>
		// What the session's own agents said and the plugin's lines are no news to it.
		and(
			eq(each.channel, channel),
			eq(each.root, root),
			gt(each.n, run.heardUpTo),
			lt(each.n, n),
			or(eq(each.kind, "said"), eq(each.kind, "pressed")),
		),
	);
	const newest = (
		await tx.page(
			messages,
			unheard.orderBy((each) => each.n, "desc"),
			DIGEST_MAX,
		)
	).items.filter((each) => !isOwn(each));
	const first = root === n || root <= run.heardUpTo ? undefined : await tx.get(messages, { channel, n: root });
	const top = first === undefined || isOwn(first) ? undefined : first;
	const all = top === undefined ? newest : [...newest, top];
	const before = all.slice(0, DIGEST_MAX).toReversed();
	let count = top === undefined ? 0 : 1;
	for await (const each of tx.rows(messages, unheard)) if (!isOwn(each)) count++;
	return {
		channel,
		n,
		root,
		session: row.session,
		// Stored by this plugin alone, checked by the contract as it was posted.
		author: row.author as Waiting["author"],
		whenBusy: row.whenBusy as Waiting["whenBusy"],
		parts: message.parts as Waiting["parts"],
		pressed: message.kind === "pressed",
		before: before.map(
			(each) =>
				({
					n: each.n,
					author: each.author,
					parts: each.parts,
					pressed: each.kind === "pressed",
				}) as Waiting["before"][number],
		),
		earlier: count - before.length,
	};
}
