// The writes of a thread's run and what goes with it, each a step of one transaction of the store. A write to a run that
// is gone changes nothing: a channel deleted meanwhile gets no rows back.
import {
	and,
	eq,
	EpochMs,
	epochNow,
	int,
	lit,
	obj,
	oneOf,
	query,
	type RowOf,
	type ColumnsOf,
	type SessionId,
	type Static,
	str,
	type Tx,
	union,
} from "@earendil-works/pi-roam/v1";
import type { ChannelId, RunCard, Standing } from "./contract.ts";
import type { WorkerFacts } from "./own.ts";
import { Outbox, Runs } from "./tables.ts";
import type { openTables } from "./store.ts";

type Tables = ReturnType<typeof openTables>;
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

/** Why a run wasn't begun: the thread isn't there, has a run already, or too many are going in the channel. */
export const NotBegun = oneOf("no-thread", "has-run", "full");
export type NotBegun = Static<typeof NotBegun>;
export const Begun = union([obj({ kind: lit("begun"), n: int() }), obj({ kind: lit("not"), why: NotBegun })]);

export async function isFull(tx: Tx, { runs }: Tables, channel: ChannelId, cap: number): Promise<boolean> {
	let going = 0;
	for (const standing of GOING) {
		// by_standing
		const { items } = await tx.page(
			runs,
			query(Runs).where((row) => and(eq(row.standing, standing), eq(row.channel, channel))),
			cap,
		);
		going += items.length;
	}
	return going >= cap;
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
	tx.update(runs, { channel, root }, { asked: n });
	tx.put(outbox, {
		channel,
		n,
		session: run.session,
		author: run.startedBy,
		whenBusy,
		state: "waiting",
		tries: 0,
		error: "",
	});
}

/** Message `n` is in front of the agent, with the thread before it. */
export async function delivered(
	tx: Tx,
	{ runs, outbox }: Tables,
	{ channel, root, n }: { channel: ChannelId; root: number; n: number },
): Promise<void> {
	const run = await tx.get(runs, { channel, root });
	tx.delete(outbox, { channel, n });
	if (run === undefined) return;
	const started = run.standing === "starting" ? { standing: "working", since: epochNow() } : {};
	tx.update(runs, { channel, root }, { heardUpTo: Math.max(run.heardUpTo, n), ...started });
}

/** Message `n` could not be delivered: a run it was to start could not start. */
export async function notDelivered(
	tx: Tx,
	{ runs, outbox }: Tables,
	{ channel, root, n, reason }: { channel: ChannelId; root: number; n: number; reason: string },
): Promise<void> {
	const run = await tx.get(runs, { channel, root });
	const row = await tx.get(outbox, { channel, n });
	if (row !== undefined) tx.update(outbox, { channel, n }, { state: "failed", error: reason });
	if (run?.standing === "starting" && run.startedWith === n)
		tx.update(runs, { channel, root }, { standing: "could-not-start", reason, since: epochNow() });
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
export async function interrupted(tx: Tx, tables: Tables, before: EpochMs): Promise<ChannelId[]> {
	const channels = new Set<ChannelId>();
	// by_standing
	const starting = query(Runs).where((row) => eq(row.standing, "starting"));
	const found: RunRow[] = [];
	for await (const run of tx.rows(tables.runs, starting)) if (run.since < before) found.push(run);
	for (const { channel, root } of found) {
		await couldNotStart(tx, tables, { channel, root, reason: "interrupted" });
		channels.add(channel);
	}
	return [...channels];
}

/** Where a run stands, as what is known of its session says, by the `told`th facts of its worker. */
export type Stood = {
	readonly channel: ChannelId;
	readonly root: number;
	readonly standing: Standing;
	readonly reason: string;
	readonly told: number;
};

/** Writes where the run stands; false: its worker told something newer meanwhile, and nothing was written. */
export async function stand(
	tx: Tx,
	{ runs, facts }: Tables,
	{ channel, root, standing, reason, told }: Stood,
): Promise<boolean> {
	const run = await tx.get(runs, { channel, root });
	if (run === undefined) return true;
	if (((await tx.get(facts, { session: run.session }))?.told ?? 0) !== told) return false;
	if (run.standing === standing && run.reason === reason) return true;
	const since = run.standing === standing ? run.since : epochNow();
	tx.update(runs, { channel, root }, { standing, reason, since });
	return true;
}

/** The agent has taken up message `n`: nothing is asked of it that it hasn't read. */
export async function takenUp(
	tx: Tx,
	{ runs }: Tables,
	{ channel, root, n }: { channel: ChannelId; root: number; n: number },
): Promise<void> {
	if ((await tx.get(runs, { channel, root }))?.asked === n) tx.update(runs, { channel, root }, { asked: 0 });
}

/** Keeps what the session's worker told; the session was started by no channel: nothing. */
export async function tell(
	tx: Tx,
	{ facts }: Tables,
	{ session, incarnation, now }: { session: SessionId; incarnation: string; now: WorkerFacts },
): Promise<void> {
	const row = await tx.get(facts, { session });
	if (row === undefined) return;
	tx.update(facts, { session }, { ...now, wakeAt: now.wakeAt ?? NONE, incarnation, told: row.told + 1 });
}

/** The session was removed: its run says so, and nothing else of it stays. Answers the channels told. */
export async function forget(tx: Tx, { runs, outbox, facts }: Tables, session: SessionId): Promise<ChannelId[]> {
	const channels: ChannelId[] = [];
	// by_session, both
	for await (const { channel, root } of tx.rows(
		runs,
		query(Runs).where((row) => eq(row.session, session)),
	)) {
		channels.push(channel);
		tx.update(runs, { channel, root }, { standing: "gone", reason: "", since: epochNow() });
	}
	for await (const { channel, n } of tx.rows(
		outbox,
		query(Outbox).where((row) => eq(row.session, session)),
	))
		tx.delete(outbox, { channel, n });
	tx.delete(facts, { session });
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
] as const satisfies (keyof RunRow)[];

/** A run as its card has it. Only this plugin writes one, with the contract's own standings. */
export function cardOf(run: Pick<RunRow, (typeof CARD)[number]>): RunCard {
	const standing = run.standing as Standing;
	const going = standing === "working" || standing === "needs-you";
	const over = standing === "settled" || standing === "failed" || standing === "stopped";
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
		waiting: over && run.asked !== 0,
	};
}
