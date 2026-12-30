// The writes of a team, each a step of one transaction of the store: its record is read as far as an act needs it,
// changed by `team-rules.ts`, and what changed is written back. A write to a team that is gone changes nothing.
import {
	and,
	arr,
	type ColumnsOf,
	eq,
	type EpochMs,
	epochNow,
	int,
	nullable,
	obj,
	type PersonId,
	query,
	type RowOf,
	type SessionId,
	type Static,
	str,
	type Tx,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import type { ChannelId } from "./contract.ts";
import type { Tables } from "./run-rows.ts";
import * as T from "./team-rules.ts";
import { wordsOf } from "./agent-text.ts";
import { cardOf } from "./team-card.ts";
import {
	TeamEvents,
	TeamQuestions,
	TeamSaid,
	Teams,
	TeamSeats,
	TeamTexts,
	TeamWakes,
	TeamWorks,
} from "./team-tables.ts";

export type Thread = { readonly channel: ChannelId; readonly root: number };

/** What a team is begun with: each seat as it was confirmed. */
export const TeamBeginning = obj({
	project: str<WorkspaceId>(),
	startedBy: obj({ person: str<PersonId>(), name: str() }),
	deadline: int<EpochMs>(),
	/** The start of the server it is begun by. */
	boot: str(),
	seats: arr(
		obj({
			seat: str(),
			role: str(),
			handle: str(),
			handleName: str(),
			instructions: str(),
			briefVersion: int(),
			model: nullable(obj({ provider: str(), model: str(), thinking: str() })),
		}),
	),
	cap: int(),
});
export type TeamBeginning = Static<typeof TeamBeginning>;

const NEVER = 0 as EpochMs;

/** How many places the teams of `channel` take under its cap: every seat of each that isn't over, paused or not yet made too. */
export async function placesOfTeams(tx: Tx, { teams, teamSeats }: Tables, channel: ChannelId): Promise<number> {
	let places = 0;
	// by_outcome
	const going = query(Teams).where((row) => and(eq(row.outcome, "none"), eq(row.channel, channel)));
	for await (const { root } of tx.rows(teams, going))
		for await (const { retired } of tx.rows(teamSeats, seatsOf({ channel, root }))) if (!retired) places++;
	return places;
}

const seatsOf = ({ channel, root }: Thread) =>
	query(TeamSeats).where((row) => and(eq(row.channel, channel), eq(row.root, root)));

/** The threads of all teams that aren't over. */
export const goingTeams = (tx: Tx, { teams }: Tables): Promise<Thread[]> =>
	// by_outcome
	all(
		tx.rows(
			teams,
			query(Teams).where((row) => eq(row.outcome, "none")),
		),
		({ channel, root }) => ({ channel, root }),
	);

/** Whether thread `root` has a team, over or not. */
export const hasTeam = async (tx: Tx, { teams }: Tables, thread: Thread): Promise<boolean> =>
	(await tx.get(teams, thread)) !== undefined;

/** Puts the team of thread `root`, which message `startedWith` begins. */
export function putTeam(
	tx: Tx,
	{ teams, teamSeats, teamCards }: Tables,
	thread: Thread,
	startedWith: number,
	{ project, startedBy, deadline, boot, seats }: TeamBeginning,
): void {
	const now = epochNow();
	const row: T.TeamRow = {
		...thread,
		goal: 1,
		project,
		startedWith,
		startedBy,
		startedAt: now,
		goalAt: now,
		deadline,
		wokenAt: NEVER,
		dispatch: "open",
		pausedBy: null,
		pausedWhy: "",
		pausedAt: NEVER,
		input: startedWith,
		outcome: "none",
		endedBy: null,
		endedAt: NEVER,
		answer: 0,
		finish: null,
		recheckedBy: boot,
		assigned: 0,
		turns: 0,
		reminders: 0,
	};
	tx.put(teams, row);
	const all = seats.map(T.newSeat);
	for (const seat of all) tx.put(teamSeats, { ...thread, ...seat });
	const team = { now, team: row, seats: all, works: [], texts: [], wakes: [], questions: [], said: [], events: [] };
	tx.put(teamCards, { ...thread, card: cardOf(team) });
}

/** What may be done to a team, by name, with its arguments as plain data. */
export const TEAM_ACTS = {
	bySeat: T.bySeat,
	go: T.go,
	making: T.making,
	interrupted: T.interrupted,
	linked: T.linked,
	notReady: T.notReady,
	ready: T.ready,
	told: T.told,
	unanswered: T.unanswered,
	reopen: T.reopen,
	takenBack: T.takenBack,
	attend: T.attend,
	awaySeen: T.awaySeen,
	pause: T.pause,
	pauseFor: T.pauseFor,
	resume: T.resume,
	review: T.review,
	cancel: T.cancel,
	unstopped: T.unstopped,
	retire: T.retire,
	reconciled: T.reconciled,
	woken: T.woken,
	wakeHeld: T.wakeHeld,
	undelivered: T.undelivered,
	installed: T.installed,
	workerGone: T.workerGone,
	unreachable: T.unreachable,
	leftGone: T.leftGone,
	said: T.said,
	sessionGone: T.sessionGone,
};
export type TeamActs = typeof TEAM_ACTS;
export type ActArgs<A extends keyof TeamActs> = TeamActs[A] extends (team: T.Team, ...args: infer P) => unknown
	? P
	: never;

/** The acts that read or write the words of works. The others run without: a result may be long. */
const WORDS: ReadonlySet<string> = new Set<keyof TeamActs>([
	"bySeat",
	"go",
	"resume",
	"review",
	"retire",
	"reconciled",
	"said",
	"reopen",
]);

/** The team of `thread`, `withWords` also with what its works say; undefined: there is none. */
export async function readTeam(
	tx: Tx,
	tables: Tables,
	thread: Thread,
	withWords: boolean,
): Promise<T.Team | undefined> {
	const team = await tx.get(tables.teams, thread);
	if (team === undefined) return undefined;
	const { channel, root } = thread;
	const { goal } = team;
	const inGoal = <R extends { readonly channel: ChannelId; readonly root: number; readonly goal: number }>(
		rows: AsyncIterable<R>,
	) => all(rows, ({ channel: _c, root: _r, goal: _g, ...rest }) => rest);
	return {
		now: epochNow(),
		team,
		seats: await all(tx.rows(tables.teamSeats, seatsOf(thread)), ({ channel: _c, root: _r, ...seat }) => seat),
		// The keys, all three.
		works: await inGoal(
			tx.rows(
				tables.teamWorks,
				query(TeamWorks).where((row) => and(eq(row.channel, channel), eq(row.root, root), eq(row.goal, goal))),
			),
		),
		texts: withWords
			? await inGoal(
					tx.rows(
						tables.teamTexts,
						query(TeamTexts).where((row) =>
							and(eq(row.channel, channel), eq(row.root, root), eq(row.goal, goal)),
						),
					),
				)
			: [],
		wakes: await inGoal(
			tx.rows(
				tables.teamWakes,
				query(TeamWakes).where((row) => and(eq(row.channel, channel), eq(row.root, root), eq(row.goal, goal))),
			),
		),
		questions: await inGoal(
			tx.rows(
				tables.teamQuestions,
				query(TeamQuestions).where((row) => and(eq(row.channel, channel), eq(row.root, root), eq(row.goal, goal))),
			),
		),
		said: await textsOf(
			tx,
			tables,
			channel,
			await inGoal(
				tx.rows(
					tables.teamSaid,
					query(TeamSaid).where((row) => and(eq(row.channel, channel), eq(row.root, root), eq(row.goal, goal))),
				),
			),
			withWords,
		),
		// by_open
		events: await all(
			tx.rows(
				tables.teamEvents,
				query(TeamEvents).where((row) => and(eq(row.channel, channel), eq(row.root, root), eq(row.open, true))),
			),
			({ channel: _c, root: _r, goal: _g, at: _at, lastAt: _last, count: _count, ...event }) => event,
		),
	};
}

/** `said` with the words of the messages they are, where they are needed. */
async function textsOf(
	tx: Tx,
	{ messages }: Tables,
	channel: ChannelId,
	said: readonly Omit<T.Said, "text">[],
	withWords: boolean,
): Promise<T.Said[]> {
	const texts: T.Said[] = [];
	for (const each of said) {
		const message = withWords ? await tx.get(messages, { channel, n: each.n }) : undefined;
		texts.push({ ...each, text: message === undefined ? "" : wordsOf(message.parts as readonly SendPart[]) });
	}
	return texts;
}

async function all<R, S>(rows: AsyncIterable<R>, as: (row: R) => S): Promise<S[]> {
	const found: S[] = [];
	for await (const row of rows) found.push(as(row));
	return found;
}

/** Runs act `name` on the team of `thread`, and writes what it changed. */
export async function actOn(
	tx: Tx,
	tables: Tables,
	thread: Thread,
	name: string,
	args: readonly unknown[],
): Promise<{ readonly team: T.Team; readonly done: unknown } | undefined> {
	const team = await readTeam(tx, tables, thread, WORDS.has(name));
	if (team === undefined) return undefined;
	const was = structuredClone(team);
	// `actOnTeam` in `store.ts` is typed by the acts; what comes here is that.
	const act = TEAM_ACTS[name as keyof TeamActs] as (team: T.Team, ...args: readonly unknown[]) => unknown;
	const done = act(team, ...args);
	await writeTeam(tx, tables, thread, was, team);
	return { team, done };
}

const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);

async function writeTeam(tx: Tx, tables: Tables, thread: Thread, was: T.Team, team: T.Team): Promise<void> {
	const { goal } = team.team;
	const inGoal = { ...thread, goal };
	if (!same(was.team, team.team)) tx.put(tables.teams, team.team);
	for (const [at, seat] of team.seats.entries())
		if (!same(was.seats[at], seat)) tx.put(tables.teamSeats, { ...thread, ...seat });
	for (const [at, work] of team.works.entries())
		if (!same(was.works[at], work)) tx.put(tables.teamWorks, { ...inGoal, ...work });
	for (const [at, text] of team.texts.entries())
		// Of a team whose words weren't read there are none but new ones.
		if (!same(was.texts[at], text)) tx.put(tables.teamTexts, { ...inGoal, ...text });
	for (const { work } of was.wakes)
		if (!team.wakes.some((each) => each.work === work)) tx.delete(tables.teamWakes, { ...inGoal, work });
	for (const wake of team.wakes)
		if (
			!same(
				was.wakes.find(({ work }) => work === wake.work),
				wake,
			)
		)
			tx.put(tables.teamWakes, { ...inGoal, ...wake });
	for (const [at, { n, open }] of team.events.entries())
		if (n !== 0 && was.events[at]?.open !== open) tx.update(tables.teamEvents, { ...thread, n }, { open });
	for (const [at, question] of team.questions.entries())
		if (!same(was.questions[at], question)) tx.put(tables.teamQuestions, { ...inGoal, ...question });
	for (const [at, { text: _text, ...said }] of team.said.entries())
		if (was.said[at] === undefined || !same(was.said[at].vouchedBy, said.vouchedBy))
			tx.put(tables.teamSaid, { ...inGoal, ...said });
	await writeEvents(tx, tables, thread, team);
	const card = cardOf(team);
	const isChecked = was.team.recheckedBy !== team.team.recheckedBy;
	if (isChecked || !same(cardOf(was), card)) tx.put(tables.teamCards, { ...thread, card });
}

/** Has every card say that its team isn't compared yet: a server starts. */
export async function uncheck(tx: Tx, tables: Tables): Promise<void> {
	for (const thread of await goingTeams(tx, tables)) {
		const { card } = (await tx.get(tables.teamCards, thread))!;
		tx.put(tables.teamCards, { ...thread, card: { ...(card as object), rechecked: false } });
	}
}

/**
 * Adds the new events of `team`: one that says the same as one before only counts, unless somebody has to look at it or a
 * person did it.
 */
async function writeEvents(
	tx: Tx,
	{ teamEvents }: Tables,
	thread: Thread,
	{ events, team, now }: T.Team,
): Promise<void> {
	const news = events.filter(({ n }) => n === 0);
	if (news.length === 0) return;
	const { channel, root } = thread;
	// The key, from its end.
	const last = await tx.page(
		teamEvents,
		query(TeamEvents)
			.where((row) => and(eq(row.channel, channel), eq(row.root, root)))
			.orderBy((row) => row.n, "desc"),
		1,
	);
	let n = last.items[0]?.n ?? 0;
	for (const each of news) {
		const { n: _new, ...event } = each;
		const before =
			event.open || event.by !== null ? undefined : await sameEvent(tx, teamEvents, thread, team.goal, event);
		if (before !== undefined) {
			tx.update(teamEvents, { ...thread, n: before.n }, { count: before.count + 1, lastAt: now });
			continue;
		}
		n++;
		// Its card names it so.
		each.n = n;
		tx.put(teamEvents, { ...thread, ...event, n, goal: team.goal, at: now, lastAt: now, count: 1 });
	}
}

type EventRow = RowOf<ColumnsOf<typeof TeamEvents>>;
async function sameEvent(
	tx: Tx,
	teamEvents: Tables["teamEvents"],
	{ channel, root }: Thread,
	goal: number,
	event: Omit<T.Event, "n">,
): Promise<EventRow | undefined> {
	// by_about
	const alike = query(TeamEvents).where((row) =>
		and(eq(row.channel, channel), eq(row.root, root), eq(row.about, event.about), eq(row.seat, event.seat)),
	);
	for await (const row of tx.rows(teamEvents, alike))
		if (
			row.goal === goal &&
			!row.open &&
			row.work === event.work &&
			row.attempt === event.attempt &&
			row.person === event.person &&
			row.who === event.who &&
			row.text === event.text
		)
			return row;
	return undefined;
}

/** The threads whose team `session` sits or sat in: a session has one seat at most. */
export async function threadsOf(tx: Tx, { teamSeats }: Tables, session: SessionId): Promise<Thread[]> {
	// by_session
	return all(
		tx.rows(
			teamSeats,
			query(TeamSeats).where((row) => eq(row.session, session)),
		),
		({ channel, root }) => ({ channel, root }),
	);
}

/** Removes all there is of the teams and the sends of `channel`. The sessions stay. */
export function clearTeams(tx: Tx, tables: Tables, channel: ChannelId): void {
	tx.deleteWhere(tables.teams, (row) => eq(row.channel, channel));
	tx.deleteWhere(tables.teamSeats, (row) => eq(row.channel, channel));
	tx.deleteWhere(tables.teamWorks, (row) => eq(row.channel, channel));
	tx.deleteWhere(tables.teamTexts, (row) => eq(row.channel, channel));
	tx.deleteWhere(tables.teamWakes, (row) => eq(row.channel, channel));
	tx.deleteWhere(tables.teamEvents, (row) => eq(row.channel, channel));
	tx.deleteWhere(tables.teamQuestions, (row) => eq(row.channel, channel));
	tx.deleteWhere(tables.teamSaid, (row) => eq(row.channel, channel));
	tx.deleteWhere(tables.teamCards, (row) => eq(row.channel, channel));
	tx.deleteWhere(tables.missingChecks, (row) => eq(row.channel, channel));
	tx.deleteWhere(tables.sends, (row) => eq(row.channel, channel));
}
