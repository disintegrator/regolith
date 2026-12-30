// What may happen to a team, as functions over its record. They change the record they are given and answer what became of
// the act, or why it was refused; `team-rows.ts` reads and writes it in the store's transaction. What only the server can
// look up (`World`) is looked up before, and as old as that look.
import { createHash } from "node:crypto";
import type { ColumnsOf, EpochMs, RowOf, SessionId } from "@earendil-works/pi-roam/v1";
import type {
	Teams,
	TeamEvents,
	TeamQuestions,
	TeamSaid,
	TeamSeats,
	TeamTexts,
	TeamWakes,
	TeamWorks,
} from "./team-tables.ts";

type Of<Row> = Omit<Row, "channel" | "root">;
export type TeamRow = RowOf<ColumnsOf<typeof Teams>>;
export type SeatRow = RowOf<ColumnsOf<typeof TeamSeats>>;
export type Seat = Of<SeatRow>;
export type Work = Omit<Of<RowOf<ColumnsOf<typeof TeamWorks>>>, "goal">;
export type Texts = Pick<RowOf<ColumnsOf<typeof TeamTexts>>, "n" | "brief" | "result">;
export type Wake = Omit<Of<RowOf<ColumnsOf<typeof TeamWakes>>>, "goal">;
export type Event = Omit<Of<RowOf<ColumnsOf<typeof TeamEvents>>>, "goal" | "n" | "at" | "lastAt" | "count"> & {
	/** Its number once it is stored; 0: it is new. */
	n: number;
};
export type Question = Omit<Of<RowOf<ColumnsOf<typeof TeamQuestions>>>, "goal">;
/** A person's message to the team; `text` is read with the words of works. */
export type Said = Omit<Of<RowOf<ColumnsOf<typeof TeamSaid>>>, "goal"> & { text: string };
export type Person = { readonly person: string; readonly name: string };

/** A team as an act has it: all of its goal now, but of its events those alone that are open. */
export type Team = {
	readonly now: EpochMs;
	readonly team: TeamRow;
	seats: Seat[];
	works: Work[];
	/** The words of its works: read for the acts that need them (`WORDS` in `team-rows.ts`). */
	texts: Texts[];
	wakes: Wake[];
	questions: Question[];
	said: Said[];
	events: Event[];
};

/** A right someone lost, and on which seat; `seat` "": in the project. */
export type Lost = Person & { readonly right: string; readonly seat: string };
/** A seat whose session isn't where the team was made: `archived`, `moved` or `gone`. */
export type Away = { readonly seat: string; readonly why: string };
export type World = {
	/** This start of the server. */
	readonly boot: string;
	/** The main conversation of the calling session, as the server has it; null: it can't be told. */
	readonly main: string | null;
	readonly lost: readonly Lost[];
	readonly away: readonly Away[];
};
/** What a seat's worker read of the calling conversation as its model called a tool. */
export type Proof = {
	readonly conversation: string;
	readonly stops: number;
	/** Inputs from outside the team since the last look. `entry` 0: it still waits in the queue. */
	readonly heard: readonly { readonly entry: number; readonly by: string; readonly who: string }[];
	readonly upTo: number;
	/** The wakes its run was given. */
	readonly wakes: readonly { readonly goal: number; readonly work: number; readonly attempt: number }[];
};
export type Refused = { readonly refused: string };
const refused = (why: string): Refused => ({ refused: why });

export const FACILITATOR = "facilitator";
const NOBODY = "" as SessionId;
const NEVER = 0 as EpochMs;

export const versionOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

export const seatNamed = ({ seats }: Pick<Team, "seats">, name: string) =>
	seats.find(({ seat, retired }) => seat === name && !retired);
/** The seats that take part: nothing goes to one that isn't ready or was replaced. */
export const seatsAtWork = ({ seats }: Pick<Team, "seats">) =>
	seats.filter(({ retired, setup }) => !retired && setup === "ready");
const isOf = (work: Work, { seat, generation }: Pick<Seat, "seat" | "generation">) =>
	work.seat === seat && work.generation === generation;
const OPEN = ["queued", "claimed", "held"];
const isOut = ({ state }: Work) => state === "waiting" || OPEN.includes(state);

/** Writes down that something happened. The same again only counts (`team-rows.ts`). */
export function note(
	team: Team,
	about: string,
	seat: string,
	more: Partial<Omit<Event, "n" | "about" | "seat">> = {},
): void {
	team.events.push({
		n: 0,
		about,
		seat,
		person: "",
		who: "",
		by: null,
		work: 0,
		attempt: 0,
		open: false,
		text: "",
		...more,
	});
}

/** Has something wait for a person, once however often it is seen. */
export function attend(team: Team, about: string, seat: string, more: { person?: string; who?: string } = {}): void {
	const { person = "", who = "" } = more;
	const there = team.events.some(
		(each) => each.open && each.about === about && each.seat === seat && each.person === person && each.who === who,
	);
	if (!there) note(team, about, seat, { person, who, open: true });
}

const named = ({ person, name }: Person): Person => ({ person, name });

const settle = ({ events }: Team, seat: string, ...abouts: string[]) => {
	for (const each of events) if (each.seat === seat && abouts.includes(each.about)) each.open = false;
};

/** What keeps a seat from getting anything until a person looked. */
const HOLDS = ["outside-input", "stopped", "main-changed", "seat-archived", "seat-moved", "seat-gone"];
/** What only a try failed at: looking again is all there is to it. */
const TRIES = ["unclaimed", "undelivered", "unreachable", "no-result"];
const holdOf = ({ events }: Team, seat: string) =>
	events.find((each) => each.open && each.seat === seat && HOLDS.includes(each.about));

/** Holds each seat that is away. The others go on. */
export function awaySeen(team: Team, away: readonly Away[]): void {
	for (const { seat, why } of away) hold(team, `seat-${why}`, seat);
}

function hold(team: Team, about: string, seat: string, who = ""): void {
	attend(team, about, seat, { who });
	for (const wake of wakesOf(team, seat)) if (wake.state === "ready") wake.state = "held";
}

const wakesOf = ({ wakes, works }: Team, seat: string) =>
	wakes.filter(({ work }) => works.some((each) => each.n === work && each.seat === seat));

/** So much work given to members, or so many turns of the facilitator's, and a person has to look before there is more. */
export const MUCH = 12;
const MUCH_WORK = "much-work";
export const isMuch = ({ team: { assigned, turns } }: Pick<Team, "team">) => assigned >= MUCH || turns >= MUCH;

/** Stops handing out work. `by`: null where the server does, for `why`. */
export function pause({ team, wakes, now }: Team, by: Person | null, why = ""): void {
	for (const wake of wakes) if (wake.state === "ready") wake.state = "held";
	// Only that was too much is no reason to keep back an answer: any other takes its place.
	if (team.dispatch === "paused" && (team.pausedWhy !== MUCH_WORK || why === MUCH_WORK)) return;
	Object.assign(team, { dispatch: "paused", pausedBy: by, pausedWhy: why, pausedAt: now });
}

export function pauseFor(team: Team, lost: readonly Lost[]): void {
	pause(team, null, "right-lost");
	for (const { person, name, right, seat } of lost) attend(team, `right-lost:${right}`, seat, { person, who: name });
}

function wake(team: Team, work: Work): void {
	const seat = seatNamed(team, work.seat);
	team.wakes = team.wakes.filter((each) => each.work !== work.n);
	// One without a session yet is woken for as it gets it.
	if (seat?.setup !== "ready") return;
	// Not for a reminder: that is of a turn it has.
	if (seat.role === FACILITATOR && work.state === "queued" && team.team.turns >= MUCH) pause(team, null, MUCH_WORK);
	const may = team.team.dispatch === "open" && holdOf(team, work.seat) === undefined;
	team.wakes.push({ work: work.n, attempt: work.attempt, state: may ? "ready" : "held", at: team.now });
}

type New = Pick<Work, "purpose" | "input"> &
	Partial<Pick<Work, "check" | "required" | "writes" | "inputs" | "authors" | "batch">>;

function addWork(team: Team, { seat, generation }: Seat, brief: string, state: "queued" | "waiting", more: New): Work {
	const n = (team.works.at(-1)?.n ?? 0) + 1;
	const work: Work = {
		n,
		seat,
		generation,
		attempt: 1,
		state,
		batch: 0,
		check: "",
		required: false,
		writes: false,
		inputs: [],
		version: "",
		authors: [],
		releasedAt: state === "queued" ? team.now : NEVER,
		claimedAt: NEVER,
		endedAt: NEVER,
		remindedAt: NEVER,
		...more,
	};
	team.works.push(work);
	team.texts.push({ n, brief, result: "" });
	if (state === "queued") wake(team, work);
	return work;
}

const textOf = ({ texts }: Team, n: number) => {
	const text = texts.find((each) => each.n === n);
	if (text === undefined) throw new Error(`channels: the words of work ${n} weren't read`);
	return text;
};
const together = (one: readonly Person[], more: readonly Person[]) => [
	...new Map([...one, ...more].map((each) => [each.person, { person: each.person, name: each.name }])).values(),
];

/**
 * The results the session in `seat` hasn't been given, nor will be with what waits for it. None of a batch somebody still
 * works on: what was asked for apart stays apart until all of it is in, for the facilitator too.
 */
function notGiven({ works }: Team, seat: Pick<Seat, "seat" | "generation">): number[] {
	const given = new Set(works.flatMap((work) => (isOf(work, seat) ? work.inputs : [])));
	const isOpen = (batch: number) => batch === 0 || works.some((work) => work.batch === batch && isOut(work));
	return works.flatMap(({ n, batch, state }) => (state === "submitted" && !given.has(n) && !isOpen(batch) ? [n] : []));
}

/**
 * Asks the facilitator for one more decision: with the one that waits for them already, if there is one. It gets every
 * result it wasn't given yet, whatever it is asked for.
 */
function askFacilitator(team: Team, brief: string, its: readonly number[] = []) {
	const seat = seatNamed(team, FACILITATOR);
	const { input } = team.team;
	if (seat === undefined) return attend(team, "no-facilitator", "");
	const inputs = [...new Set([...its, ...notGiven(team, seat)])].toSorted((a, b) => a - b);
	const authors = authorsOf(team, inputs);
	const waiting = team.works.find((work) => isOf(work, seat) && work.state === "queued");
	if (waiting === undefined) {
		addWork(team, seat, brief, "queued", { purpose: "", input, inputs, authors: together([], authors) });
		return;
	}
	const text = textOf(team, waiting.n);
	text.brief = [text.brief, brief].filter((line) => line !== "").join("\n");
	waiting.inputs = [...new Set([...waiting.inputs, ...inputs])];
	waiting.authors = together(waiting.authors, authors);
	waiting.input = input;
	if (!team.events.some((each) => each.open && each.about === "unclaimed" && each.seat === FACILITATOR)) return;
	// Its wake is spent: no other comes by itself.
	settle(team, FACILITATOR, "unclaimed");
	waiting.attempt++;
	wake(team, waiting);
}

/** Has the team begin on its goal, which `brief` says. */
export function go(team: Team, brief: string): { readonly done: true } | Refused {
	const its = team.team;
	if (its.outcome !== "none") return refused("over");
	if (its.wokenAt !== NEVER) return refused("started");
	if (team.seats.some(({ retired, setup }) => !retired && setup !== "ready")) return refused("not-ready");
	for (const { seat } of team.seats) settle(team, seat, "rights-kept");
	its.wokenAt = team.now;
	its.input = its.startedWith;
	askFacilitator(team, brief);
	return { done: true };
}

/**
 * Has one caller alone go on with a seat: from here on a session may be made that nobody has written down yet. What a try
 * before this one left is gone on with only once that is over, which shows. `anew`: who has a session made though one may
 * have been.
 */
export function making(team: Team, name: string, anew: Person | null): { readonly setup: string } | Refused {
	const seat = seatNamed(team, name);
	if (seat === undefined) return refused("no-such-seat");
	if (team.team.outcome !== "none") return refused("over");
	if (seat.setup === "making") {
		const shown = team.events.some((each) => each.open && each.about === "seat-uncertain" && each.seat === name);
		// Whoever makes it now may still come back with it.
		if (!shown) return refused("being-made");
		if (anew === null) return refused("seat-uncertain");
		settle(team, name, "seat-uncertain");
		note(team, "made-anew", name, { by: named(anew) });
	}
	if (seat.setup === "made") {
		if (!team.events.some((each) => each.open && each.about === "not-ready" && each.seat === name))
			return refused("being-made");
		settle(team, name, "not-ready");
	}
	if (seat.setup === "unmade") seat.setup = "making";
	return { setup: seat.setup };
}

/** Writes down the session made for a seat; false: nobody waits for it any more, and who started the team may remove it. */
export function linked(team: Team, name: string, generation: number, session: SessionId): boolean {
	const seat = seatNamed(team, name);
	if (seat?.setup !== "making" || seat.generation !== generation) {
		attend(team, "session-left", name, { who: session });
		return false;
	}
	Object.assign(seat, { session, setup: "made" });
	return true;
}

/** The sessions made for no seat, by `linked`. */
export const sessionsLeft = ({ events }: Team) =>
	events.filter(({ open, about }) => open && about === "session-left").map(({ who }) => who as SessionId);

/** A session that was left is gone. */
export function leftGone(team: Team, session: SessionId): void {
	for (const each of team.events) if (each.about === "session-left" && each.who === session) each.open = false;
}

/** A seat that isn't ready stays one a person sees. `unmade`: it is known that there is no session. */
export function notReady(team: Team, name: string, why: string, unmade: boolean): void {
	const seat = seatNamed(team, name);
	if (seat === undefined || seat.setup === "ready" || seat.setup === "gone") return;
	if (unmade && seat.setup === "making") seat.setup = "unmade";
	settle(team, name, "not-ready", "seat-uncertain");
	attend(team, seat.setup === "making" ? "seat-uncertain" : "not-ready", name, { who: why });
}

/** The server that was making these seats is gone. */
export function interrupted(team: Team): void {
	for (const { seat, retired, setup } of team.seats)
		if (!retired && setup !== "ready") notReady(team, seat, "interrupted", false);
}

/** Its session is there, its maker has no rights of their own there, and its main conversation is known. */
export function ready(team: Team, name: string, conversation: string): void {
	const seat = seatNamed(team, name);
	if (seat?.setup !== "made") return;
	Object.assign(seat, { conversation, setup: "ready" });
	settle(team, name, "not-ready", "seat-uncertain");
	for (const work of team.works) if (isOf(work, seat) && work.state === "queued") wake(team, work);
}

/** Takes note of a Stop, once: the attempts it ended are over, and only a person has them begin again. */
function stopsSeen(team: Team, seat: Seat, stops: number): void {
	const news = stops > seat.stops;
	seat.stops = stops;
	// Once it is over the team stops its seats itself.
	if (!news || team.team.outcome !== "none") return;
	for (const work of team.works)
		if (isOf(work, seat) && (work.state === "queued" || work.state === "claimed")) {
			end(team, work, "stopped");
			dropWaiting(team, work.n);
		}
	hold(team, "stopped", seat.seat);
}

function end(team: Team, work: Work, state: "submitted" | "blocked" | "stopped" | "cancelled" | "seen"): void {
	Object.assign(work, { state, endedAt: team.now });
	team.wakes = team.wakes.filter((each) => each.work !== work.n);
}

/** Who the caller is, by its link and what its worker read; and what that says of its seat. */
export function admitted(team: Team, session: SessionId, proof: Proof, { main, away }: World): Seat | Refused {
	const seat = team.seats.find((each) => each.session === session);
	if (seat === undefined) return refused("not-a-seat");
	if (seat.retired) return refused("retired");
	if (seat.setup !== "ready") return refused("not-ready");
	awaySeen(team, away);
	if (main !== seat.conversation) {
		pause(team, null, "main-changed");
		hold(team, "main-changed", seat.seat);
		return refused("main-changed");
	}
	if (proof.conversation !== seat.conversation) return refused("not-the-main-conversation");
	stopsSeen(team, seat, proof.stops);
	for (const { entry, by, who } of proof.heard)
		if (entry === 0 || entry > seat.heardUpTo) hold(team, "outside-input", seat.seat, `${by}:${who}`);
	seat.heardUpTo = Math.max(seat.heardUpTo, proof.upTo);
	return seat;
}

/** Why a seat may get or do nothing now. */
function mayNot(team: Team, seat: Seat, { boot, lost }: World): Refused | undefined {
	const its = team.team;
	if (its.recheckedBy !== boot) return refused("not-rechecked");
	if (its.outcome !== "none") return refused("over");
	const held = holdOf(team, seat.seat);
	if (held !== undefined) return refused(held.about);
	if (lost.length > 0) {
		pauseFor(team, lost);
		return refused("right-lost");
	}
	return its.dispatch === "open" ? undefined : refused("paused");
}

/** What a seat is refused for only as long as it lasts: it is woken again as that is over. */
const isPassing = (why: string) => HOLDS.includes(why) || ["not-rechecked", "right-lost", "paused"].includes(why);

/**
 * Has what a seat claimed wait again, for its turn ends with it undone: going on wakes it for that anew. What it hands in
 * before then is still its result.
 */
function putBack(team: Team, session: SessionId): void {
	const seat = team.seats.find((each) => each.session === session);
	if (seat === undefined) return;
	for (const work of team.works)
		if (isOf(work, seat) && work.state === "claimed") {
			work.state = "queued";
			// A reminder of it on its way is none any more.
			team.wakes = team.wakes.filter((each) => each.work !== work.n);
		}
}

/** The most a result, a reason or a brief may have, in bytes: what a message may. */
export const WORDS_MAX = 30_000;
const isLong = (text: string) => Buffer.byteLength(text) > WORDS_MAX;

export type Brief = {
	readonly work: number;
	readonly attempt: number;
	/** What the team is for, as it was first said: for the facilitator, whose later work doesn't say it again. */
	readonly goal: string;
	readonly brief: string;
	readonly check: string;
	readonly writes: boolean;
	/** The members as they may be given work: for the facilitator. */
	readonly members: readonly { readonly name: string; readonly busy: boolean }[];
	/** Results that go with it, as they were handed in. */
	readonly given: readonly { readonly from: string; readonly version: string; readonly text: string }[];
	/** What people wrote to the team before this work, up to `input`: for the facilitator, who may not remember it. */
	readonly said: readonly string[];
	/** The newest message of a person's that it tells of: what `finish` has to name. */
	readonly input: number;
	readonly duplicate: boolean;
};

/** Gives a seat what waits for it; asked again, the newest it has. */
export function claim(team: Team, seat: Seat, proof: Proof, world: World): Brief | Refused {
	const no = mayNot(team, seat, world);
	if (no !== undefined) return no;
	const { goal } = team.team;
	const mine = team.works.filter((work) => isOf(work, seat));
	const work =
		mine.find(
			({ n, state, attempt }) =>
				state === "queued" &&
				proof.wakes.some((each) => each.goal === goal && each.work === n && each.attempt === attempt),
		) ?? mine.findLast(({ state }) => state === "claimed");
	if (work === undefined) return refused("nothing");
	const duplicate = work.state === "claimed";
	if (!duplicate && seat.role === FACILITATOR && team.team.turns >= MUCH) {
		pause(team, null, MUCH_WORK);
		return refused("paused");
	}
	settle(team, seat.seat, "unclaimed", "undelivered", "no-result");
	Object.assign(work, { state: "claimed", claimedAt: team.now });
	// Whoever claims is at it, whatever its worker said last.
	seat.now = "running";
	team.wakes = team.wakes.filter((each) => each.work !== work.n);
	if (!duplicate) {
		if (seat.role === FACILITATOR) {
			team.team.turns++;
			// What it decides from here on it decides by this one.
			for (const each of mine) if (each !== work && each.state === "claimed") end(team, each, "seen");
		}
	}
	const given = work.inputs.map((n) => {
		const from = team.works.find((each) => each.n === n)!;
		return { from: nameOf(team, from), version: from.version, text: textOf(team, n).result };
	});
	const first = team.works[0]!;
	const leads = seat.role === FACILITATOR;
	const { news, before } = leads ? wordsFor(team, work) : { news: [], before: [] };
	return {
		work: work.n,
		attempt: work.attempt,
		goal: leads ? textOf(team, first.n).brief : "",
		brief: [textOf(team, work.n).brief, ...news].filter((line) => line !== "").join("\n"),
		check: work.check,
		writes: work.writes,
		members: leads
			? membersOf(team).map((each) => ({ name: nameOf(team, each), busy: isBusy(team, each.seat) }))
			: [],
		given,
		said: before,
		input: work.input,
		duplicate,
	};
}

/** The last of `texts` that fit into `bytes`, and how many didn't. */
function newest(texts: readonly string[], bytes: number): string[] {
	let left = bytes;
	const from = texts.findLastIndex((text) => (left -= Buffer.byteLength(text)) < 0) + 1;
	return from === 0 ? [...texts] : [`(${from} earlier left out: they are in the thread.)`, ...texts.slice(from)];
}

const membersOf = ({ seats }: Team) => seats.filter(({ role, retired }) => role === "member" && !retired);

/** What the facilitator calls a seat, and is told of it by: its handle's name, with a number where two have the same. */
function nameOf({ seats }: Team, { seat, generation }: Pick<Seat, "seat" | "generation">): string {
	const its = seats.find((each) => each.seat === seat && each.generation === generation)!;
	const alike = [
		...new Set(seats.flatMap((each) => (each.handleName === its.handleName ? [each.seat] : []))),
	].toSorted();
	return alike.length === 1 ? its.handleName : `${its.handleName} ${alike.indexOf(seat) + 1}`;
}

/** Whether a member has a piece of work, or one that a person may have it take up again: they have one at a time. */
const isBusy = ({ works }: Team, name: string) =>
	works.some((work) => work.seat === name && (isOut(work) || work.state === "stopped"));

/** What people wrote to the team that the facilitator gets with `work`: what is new with it, and what it had before. */
function wordsFor(team: Team, { n, input }: Work): { readonly news: string[]; readonly before: string[] } {
	const last = team.works.findLast((each) => each.seat === FACILITATOR && each.n < n);
	const since = last?.input ?? team.team.startedWith;
	const its = team.said.filter((each) => each.n <= input);
	const lines = (all: readonly Said[], bytes: number) =>
		newest(
			all.map(({ n: at, by, text }) => {
				const question = team.questions.find(({ answer }) => answer === at);
				return question === undefined ? `${by.name}: ${text}` : `${by.name} answered “${question.text}”: ${text}`;
			}),
			bytes,
		);
	return {
		news: lines(
			its.filter((each) => each.n > since),
			WORDS_MAX,
		),
		before: lines(
			its.filter((each) => each.n <= since),
			WORDS_MAX,
		),
	};
}

/**
 * Everybody whose words go out with what a seat has or gets; `session` null: any seat. Beside who started the team, that
 * is whose words are in its work, and for the facilitator all who wrote to the team, unless somebody answers for them.
 */
export function speakers(team: Team, session: SessionId | null): Person[] {
	const its = team.seats.filter((seat) => session === null || seat.session === session);
	const works = team.works.filter((work) => isOut(work) && its.some((seat) => isOf(work, seat)));
	const wrote = works.some((work) => work.seat === FACILITATOR)
		? team.said.flatMap(({ by, vouchedBy }) => (vouchedBy === null ? [by] : []))
		: [];
	return together([team.team.startedBy], [...works.flatMap(({ authors }) => authors), ...wrote]);
}

/** Takes back a claim whose brief wasn't given after all: a right went between the claim and the answer. */
export function takenBack(team: Team, { work: n, attempt }: Attempt, lost: readonly Lost[]): void {
	const work = team.works.find((each) => each.n === n);
	if (work?.state === "claimed" && work.attempt === attempt)
		Object.assign(work, { state: "queued", claimedAt: NEVER });
	pauseFor(team, lost);
}

/**
 * Takes a result as handed in, and hands on what that releases: each work that waited for it and has all it waits for;
 * where none does, the facilitator decides once its batch is over.
 */
function release(team: Team, work: Work): void {
	end(team, work, "submitted");
	const isIn = (n: number) => team.works.find((each) => each.n === n)?.state === "submitted";
	const next = team.works.filter((each) => each.state === "waiting" && each.inputs.includes(work.n));
	for (const each of next)
		if (each.inputs.every(isIn)) {
			each.authors = together(each.authors, authorsOf(team, each.inputs));
			Object.assign(each, { state: "queued", releasedAt: team.now });
			wake(team, each);
		}
	if (next.length === 0) batchOver(team, work.batch);
}

/**
 * Once nothing of a batch is out and no step follows it, asks the facilitator, once, with every result of it, and says
 * what of it won't come: whichever of them was last.
 */
function batchOver(team: Team, batch: number): void {
	const its = team.works.filter((each) => each.batch === batch);
	if (batch === 0 || its.some(isOut)) return;
	const ns = its.map(({ n }) => n);
	const lines = [
		...its.flatMap((each) => {
			if (each.state === "blocked") return [`${nameOf(team, each)} is blocked: ${textOf(team, each.n).result}`];
			if (each.state === "cancelled") return [`${nameOf(team, each)} left the team before its work was done.`];
			return each.state === "stopped" ? [`${nameOf(team, each)} was stopped.`] : [];
		}),
		...team.works
			.filter(({ state, inputs }) => state === "cancelled" && inputs.some((n) => ns.includes(n)))
			.map((each) => `What ${nameOf(team, each)} was to do next is dropped.`),
	];
	const all = its.filter(({ state }) => state === "submitted").map(({ n }) => n);
	const brief = lines.length === 0 ? "All you asked for is in." : lines.join("\n");
	askFacilitator(team, brief, all);
	// Also of what won't come: why is somebody's words too.
	const asked = team.works.findLast((work) => work.seat === FACILITATOR && work.state === "queued");
	if (asked !== undefined) asked.authors = together(asked.authors, authorsOf(team, ns));
}

const authorsOf = ({ works }: Team, ns: readonly number[]) =>
	works.filter(({ n }) => ns.includes(n)).flatMap(({ authors }) => authors);

export type Attempt = { readonly work: number; readonly attempt: number };

export function submit(
	team: Team,
	seat: Seat,
	{ result, ...its }: Attempt & { readonly result: string },
	world: World,
): { readonly state: string } | Refused {
	const work = team.works.find((each) => each.n === its.work && isOf(each, seat));
	if (work === undefined) return refused("not-yours");
	const version = versionOf(result);
	const same = work.attempt === its.attempt && work.version === version;
	if (same && (work.state === "submitted" || work.state === "held")) return { state: work.state };
	if (isLong(result)) return refused("too-long");
	if (work.attempt !== its.attempt || !isInHand(work) || team.team.outcome !== "none") {
		note(team, "aside", seat.seat, { ...its, text: result });
		return { state: "aside" };
	}
	work.version = version;
	textOf(team, work.n).result = result;
	return handIn(team, seat, work, world);
}

/** Whether a seat has a piece of work: also one that waits again because its team or seat has to (`putBack`). */
const isInHand = ({ state, claimedAt }: Work) => state === "claimed" || (state === "queued" && claimedAt !== NEVER);

/** Hands on what a seat handed in, or holds it for as long as the team or the seat may not go on. */
function handIn(team: Team, seat: Seat, work: Work, { boot, lost }: World): { readonly state: string } {
	if (lost.length > 0) pauseFor(team, lost);
	const may = team.team.dispatch === "open" && team.team.recheckedBy === boot && holdOf(team, seat.seat) === undefined;
	if (may) handOn(team, work);
	else work.state = "held";
	return { state: work.state };
}

/** Lets go what was handed in: a result, or without a `version` why there is none. */
function handOn(team: Team, work: Work): void {
	if (work.version !== "") return release(team, work);
	end(team, work, "blocked");
	dropWaiting(team, work.n);
	batchOver(team, work.batch);
}

export function block(
	team: Team,
	seat: Seat,
	{ why, ...its }: Attempt & { readonly why: string },
	world: World,
): { readonly state: string } | Refused {
	const work = team.works.find((each) => each.n === its.work && isOf(each, seat));
	if (work === undefined || work.attempt !== its.attempt) return refused("not-yours");
	if (work.version === "" && (work.state === "blocked" || work.state === "held")) return { state: work.state };
	if (!isInHand(work) || team.team.outcome !== "none") return refused("not-yours");
	if (isLong(why)) return refused("too-long");
	textOf(team, work.n).result = why;
	return handIn(team, seat, work, world);
}

/** What waited for work `n`, which won't be handed in, waits for nothing any more: the facilitator plans anew. */
function dropWaiting(team: Team, n: number): void {
	for (const each of team.works)
		if (each.state === "waiting" && each.inputs.includes(n)) {
			end(team, each, "cancelled");
			dropWaiting(team, each.n);
		}
}

export type Step = Pick<Work, "seat" | "purpose" | "check" | "required" | "writes"> & { readonly brief: string };

/**
 * Whether a member may be changing files: one whose work says so and isn't over, or was ended from outside while its
 * session isn't known to have stopped. `but`: whose doesn't count. Only of work given out here: anybody else may change them at any time.
 */
const isWriting = ({ works, seats }: Team, but?: Seat) =>
	works.some((work) => {
		if (!work.writes || (but !== undefined && isOf(work, but))) return false;
		if (isOut(work)) return true;
		const seat = seats.find((each) => isOf(work, each));
		const wasEnded = work.claimedAt !== NEVER && (work.state === "stopped" || work.state === "cancelled");
		return wasEnded && seat !== undefined && seat.setup !== "gone" && seat.now !== "idle";
	});

/** Gives out a batch at once, and the one step approved to follow it, which gets all its results. */
export function assign(
	team: Team,
	seat: Seat,
	args: { readonly steps: readonly Step[]; readonly next: Step | null },
	world: World,
): { readonly works: readonly number[] } | Refused {
	if (seat.role !== FACILITATOR) return refused("not-the-facilitator");
	const no = mayNot(team, seat, world);
	if (no !== undefined) return no;
	if (isFinishing(team)) return refused("finishing");
	/** The member called so, by the seat's own name from here on. */
	const meant = (step: Step): Step => ({
		...step,
		seat: membersOf(team).find((each) => nameOf(team, each) === step.seat)?.seat ?? "",
	});
	const steps = args.steps.map(meant);
	const next = args.next === null ? null : meant(args.next);
	const all = next === null ? steps : [...steps, next];
	if (steps.length === 0 || new Set(steps.map((each) => each.seat)).size !== steps.length)
		return refused("no-such-batch");
	if (all.some((each) => seatNamed(team, each.seat)?.role !== "member")) return refused("no-such-member");
	if (all.some(({ brief }) => isLong(brief))) return refused("too-long");
	if (all.some(({ required, check }) => required && check.trim() === "")) return refused("unnamed-check");
	if (all.some((each) => isBusy(team, each.seat))) return refused("busy");
	const writers = all.filter(({ writes }) => writes).length;
	if (writers > 1 || (writers === 1 && isWriting(team))) return refused("second-writer");
	if (!team.works.some((work) => isOf(work, seat) && work.state === "claimed")) return refused("nothing-claimed");
	if (team.team.assigned >= MUCH) {
		pause(team, null, MUCH_WORK);
		return refused("paused");
	}
	const { input } = team.team;
	const batch = Math.max(0, ...team.works.map((work) => work.batch)) + 1;
	// Whoever's words the facilitator has before it may be in what it writes: their rights go along.
	const authors = speakers(team, seat.session).filter(({ person }) => person !== team.team.startedBy.person);
	const add = ({ seat: name, brief, ...step }: Step, state: "queued" | "waiting", inputs: number[], at: number) =>
		addWork(team, seatNamed(team, name)!, brief, state, { ...step, input, authors, inputs, batch: at }).n;
	const works = steps.map((step) => add(step, "queued", [], batch));
	team.team.assigned += all.length;
	return { works: next === null ? works : [...works, add(next, "waiting", works, batch + 1)] };
}

/** The required checks that aren't done, each with the state it is in: by the newest batch that was to do it. */
export function missing({ works }: Team): { readonly check: string; readonly why: string; readonly seat: string }[] {
	const checks = [...new Set(works.flatMap(({ check, required }) => (required && check !== "" ? [check] : [])))];
	return checks.flatMap((check) => {
		const all = works.filter((work) => work.check === check);
		const newest = Math.max(...all.map(({ batch }) => batch));
		const its = all.filter(({ batch }) => batch === newest);
		if (its.some(({ state }) => state === "submitted")) return [];
		const { seat, state } = its.at(-1)!;
		return [{ check, why: state, seat }];
	});
}

const OUTCOMES = ["complete", "partial", "failed"];

export function finish(
	team: Team,
	seat: Seat,
	{ first, outcome }: { readonly first: number; readonly outcome: string },
	world: World,
): { readonly state: string } | Refused {
	if (seat.role !== FACILITATOR) return refused("not-the-facilitator");
	const its = team.team;
	if (its.finish !== null && its.finish.generation === seat.generation && its.finish.first === first)
		return { state: its.finish.state };
	if (!OUTCOMES.includes(outcome)) return refused("no-such-outcome");
	const no = mayNot(team, seat, world);
	if (no !== undefined) return no;
	// What it decides by is what it claimed last: a message since then isn't in it.
	const claimed = team.works.findLast((work) => isOf(work, seat) && work.state === "claimed");
	if (claimed === undefined) return refused("nothing-claimed");
	const { input } = claimed;
	if (input !== its.input) return refused("newer-input");
	if (openQuestion(team) !== undefined) return refused("open-question");
	// Stopped work is nobody's to forget: what is complete has none.
	const isLeft = (work: Work) => isOut(work) || (outcome === "complete" && work.state === "stopped");
	if (team.works.some((work) => work.seat !== seat.seat && isLeft(work))) return refused("work-open");
	if (outcome === "complete" && missing(team).length > 0) return refused("checks-missing");
	its.finish = { generation: seat.generation, first, input, outcome, state: "accepted", at: team.now };
	return { state: "accepted" };
}

/** It said that it is done: only its last words are still to come. */
const isFinishing = ({ team: { finish: its } }: Team) => its?.state === "accepted";

const openQuestion = ({ questions }: Team) => questions.find(({ state }) => state === "open");

/** Asks the people in the thread: one question at a time. The store makes it a message of the thread. */
export function ask(
	team: Team,
	seat: Seat,
	args: {
		readonly text: string;
		readonly recommendation: string;
		readonly options: readonly string[];
		/** How the thread gets it, which is the store's to know. */
		readonly post?: unknown;
	},
	world: World,
): { readonly id: number } | Refused {
	if (seat.role !== FACILITATOR) return refused("not-the-facilitator");
	const no = mayNot(team, seat, world);
	if (no !== undefined) return no;
	if (!team.works.some((work) => isOf(work, seat) && work.state === "claimed")) return refused("nothing-claimed");
	if (isFinishing(team)) return refused("finishing");
	if (openQuestion(team) !== undefined) return refused("open-question");
	const id = (team.questions.at(-1)?.id ?? 0) + 1;
	team.questions.push({
		id,
		n: 0,
		text: args.text,
		recommendation: args.recommendation,
		options: args.options.map((label, at) => ({ id: String(at + 1), label })),
		state: "open",
		generation: seat.generation,
		askedAt: team.now,
		answeredBy: null,
		option: "",
		answer: 0,
		answeredAt: NEVER,
	});
	return { id };
}

/**
 * Has a team whose answer wasn't confirmed go on, for whoever may write there: its facilitator looks again and finishes
 * again. Never by what it said since. What the caller looked up is as of now, for nobody watched the team meanwhile.
 */
export function reopen(
	team: Team,
	by: Person,
	mains: Readonly<Record<SessionId, string | null>>,
	{ boot, lost, away }: Omit<World, "main">,
): { readonly done: true } | Refused {
	const its = team.team;
	if (its.outcome !== "unconfirmed") return refused("over");
	if (lost.length > 0) {
		for (const { person, name, right, seat } of lost)
			attend(team, `right-lost:${right}`, seat, { person, who: name });
		return refused("right-lost");
	}
	for (const each of team.events) if (each.about.startsWith("right-lost:")) each.open = false;
	Object.assign(its, { outcome: "none", endedAt: NEVER, finish: null });
	// Its Stop is what was looked at; what somebody said to it from outside isn't.
	settle(team, FACILITATOR, "answer-unconfirmed", "stopped", ...TRIES);
	note(team, "reopened", "", { by: named(by) });
	reconciled(team, mains, { boot, lost, away });
	askFacilitator(team, "Your answer couldn't be posted. Look again, finish again, and give it in your last message.");
	return { done: true };
}

/** Whether the answer of the run whose first entry is `first` is still to come. */
const awaited = ({ team: { finish: its } }: Team, seat: Seat | undefined, first: number) =>
	its !== null && seat?.role === FACILITATOR && its.generation === seat.generation && its.first === first;

/** What the facilitator claimed is decided. */
function seen(team: Team): void {
	for (const work of team.works) if (work.seat === FACILITATOR && work.state === "claimed") end(team, work, "seen");
}

export function unconfirm(team: Team): { readonly state: string } {
	const its = team.team;
	its.finish = { ...its.finish!, state: "unconfirmed" };
	seen(team);
	Object.assign(its, { outcome: "unconfirmed", endedAt: team.now });
	attend(team, "answer-unconfirmed", FACILITATOR);
	return { state: "unconfirmed" };
}

/** `post`: how the thread gets it, which is the store's to know. */
export type End = {
	readonly first: number;
	readonly text: string;
	readonly whole: boolean;
	readonly post?: unknown;
};

/**
 * Takes the exact end of the run that called `finish`, or says why it is none. `posted`: from this act on it is the
 * answer, for the store to post with the outcome in the same transaction.
 */
export function answered(
	team: Team,
	seat: Seat,
	{ first, text, whole }: End,
	{ boot, lost }: World,
): { readonly state: string; readonly missing?: ReturnType<typeof missing> } {
	const its = team.team;
	const { finish: its_finish } = its;
	if (its_finish === null || !awaited(team, seat, first)) return { state: "none" };
	if (its_finish.state !== "accepted") return { state: its_finish.state };
	if (its.recheckedBy !== boot) return { state: "wait" };
	if (!whole || text.trim() === "") return unconfirm(team);
	if (lost.length > 0) pauseFor(team, lost);
	const isPaused = its.dispatch !== "open" && its.pausedWhy !== MUCH_WORK;
	if (isPaused || its.input !== its_finish.input || holdOf(team, seat.seat) !== undefined) {
		its.finish = { ...its_finish, state: "overtaken" };
		note(team, "overtaken", seat.seat, { text });
		if (its.input !== its_finish.input) {
			// What was written has it woken already, and says nothing of the answer.
			its.finish = null;
			askFacilitator(team, "Your answer wasn't posted, because somebody wrote meanwhile. Give it again in full.");
		}
		return { state: "overtaken" };
	}
	its.finish = { ...its_finish, state: "posted" };
	seen(team);
	Object.assign(its, { outcome: its_finish.outcome, endedAt: team.now });
	return { state: "posted", missing: missing(team) };
}

/** The run that called `finish` is over and told no answer, or may tell none any more. */
export function unanswered(team: Team, session: SessionId, first: number): { readonly state: string } {
	const seat = team.seats.find((each) => each.session === session);
	if (!awaited(team, seat, first)) return { state: "none" };
	const { state } = team.team.finish!;
	return state === "accepted" ? unconfirm(team) : { state };
}

export type Told = {
	readonly now: string;
	/** It was so for a while: between a wake and its turn a seat is idle too. */
	readonly quiet: boolean;
	/** What its agent waits for a person to answer in its own session. */
	readonly asks: readonly string[];
	readonly stops: number;
	readonly at: EpochMs;
};

export function told(team: Team, session: SessionId, { now, quiet, asks, stops, at }: Told, boot: string): void {
	const seat = team.seats.find((each) => each.session === session);
	// One that was long in coming says nothing of now.
	if (seat === undefined || at < seat.toldAt) return;
	const name = seat.seat;
	Object.assign(seat, { now, toldAt: at, toldTo: boot });
	// Of one that was replaced only that is asked: whether it still works.
	if (seat.retired) return;
	stopsSeen(team, seat, stops);
	settle(team, name, "unreachable");
	for (const each of team.events)
		if (each.seat === name && each.about === "asks" && !asks.includes(each.who)) each.open = false;
	for (const who of asks) attend(team, "asks", name, { who });
	if (now !== "idle") return;
	settle(team, name, "stop-unconfirmed");
	if (quiet) turnOver(team, seat, at, boot);
}

/** The turn of a seat is over: what it left lying is seen to. */
function turnOver(team: Team, seat: Seat, at: EpochMs, boot: string): void {
	const name = seat.seat;
	const { dispatch, recheckedBy, outcome } = team.team;
	if (outcome !== "none" || dispatch !== "open" || recheckedBy !== boot || holdOf(team, name) !== undefined) return;
	const left = leftUndone(team, seat);
	if (left !== undefined) return leftAlone(team, seat, left, at);
	// Its wake went out and its turn is over, and nobody claimed: no wake comes again by itself.
	const spent = wakesOf(team, name).some((wake) => wake.state === "sent" && at >= wake.at);
	if (spent) attend(team, "unclaimed", name);
}

/**
 * What a seat claimed and nothing will come of by itself, once its turn is over. A facilitator that gave out work, asked or
 * finished has done its part: it is woken by what comes of that.
 */
function leftUndone(team: Team, seat: Seat): Work | undefined {
	const claimed = team.works.findLast((work) => isOf(work, seat) && work.state === "claimed");
	if (claimed === undefined || seat.role !== FACILITATOR) return claimed;
	const isComing =
		openQuestion(team) !== undefined ||
		team.team.finish?.state === "accepted" ||
		team.works.some((work) => work !== claimed && (isOut(work) || work.state === "stopped"));
	return isComing ? undefined : claimed;
}

/** Reminds a seat once of what it left undone; the next time a person sees it. */
function leftAlone(team: Team, { seat }: Seat, work: Work, at: EpochMs): void {
	const its_wake = team.wakes.find((each) => each.work === work.n);
	// Told before it claimed, or before the reminder came.
	if (at < work.claimedAt || (its_wake !== undefined && (its_wake.state !== "sent" || at < its_wake.at))) return;
	if (work.remindedAt !== NEVER) return attend(team, "no-result", seat);
	work.remindedAt = team.now;
	team.team.reminders++;
	wake(team, work);
}

/** Whether a seat has work whose wake went out and which still waits to be claimed. */
const hasSpent = (team: Team, seat: string) => wakesOf(team, seat).some(({ state }) => state === "sent");

/** Whether a seat has something under way that only its worker can bring on: without one it has to be started. */
export function needsWorker(team: Team, session: SessionId): boolean {
	const seat = team.seats.find((each) => each.session === session);
	const { finish: its, outcome } = team.team;
	if (seat === undefined || seat.retired || seat.setup !== "ready" || holdOf(team, seat.seat) !== undefined)
		return false;
	if (its?.state === "accepted" && awaited(team, seat, its.first)) return true;
	// What it waits for starts one: Pi does, with the answer.
	if (outcome !== "none" || seat.now === "parked") return false;
	const seen = team.events.some((each) => each.open && each.seat === seat.seat && TRIES.includes(each.about));
	return seat.now === "running" || (!seen && hasSpent(team, seat.seat));
}

/** Its worker has the tools of its role, and what it needs to say who it is. */
export function installed(team: Team, session: SessionId, worker: string): void {
	const seat = team.seats.find((each) => each.session === session);
	if (seat !== undefined) seat.readyOn = worker;
}

/** The worker of a seat is gone; answers whether it has to be started again. */
export function workerGone(team: Team, session: SessionId, worker: string): boolean {
	const seat = team.seats.find((each) => each.session === session);
	// Another one is there already.
	if (seat === undefined || (seat.readyOn !== "" && seat.readyOn !== worker)) return false;
	// It had no time to say that nothing was to come.
	if (seat.now === "idle" && !seat.retired) turnOver(team, seat, team.now, team.team.recheckedBy);
	return withoutWorker(team, seat);
}

/** A seat has no worker any more; answers whether it needs one. */
function withoutWorker(team: Team, seat: Seat): boolean {
	seat.readyOn = "";
	const needs = needsWorker(team, seat.session);
	// Nothing runs without one, and nothing takes this up again.
	if (!needs && seat.now === "running") seat.now = "idle";
	return needs;
}

/** The worker of a seat couldn't be started again: nothing of it runs, and a person sees that. */
export function unreachable(team: Team, session: SessionId): void {
	const seat = team.seats.find((each) => each.session === session);
	if (seat === undefined) return;
	seat.now = "idle";
	attend(team, "unreachable", seat.seat);
}

/** Lets go on what waited: held results hand on what they release, and what is still to be done is woken for anew. */
function goOn(team: Team, sameWakes = false): void {
	const its = team.team;
	if (its.dispatch !== "open" || its.outcome !== "none") return;
	// A turn that ended meanwhile with nothing handed in: nobody was reminded then.
	for (const seat of seatsAtWork(team)) {
		const isSeen = team.events.some((each) => each.open && each.seat === seat.seat && each.about === "no-result");
		if (seat.now === "idle" && !isSeen && leftUndone(team, seat) !== undefined) putBack(team, seat.session);
	}
	// As they are now: what they release is woken for already.
	for (const work of team.works.slice()) {
		if (holdOf(team, work.seat) !== undefined || seatNamed(team, work.seat)?.setup !== "ready") continue;
		if (work.state === "held") handOn(team, work);
		else if (work.state === "queued") {
			const its_wake = team.wakes.find((each) => each.work === work.n);
			// Only a person has one tried again that couldn't be sent.
			if (its_wake?.state === "failed" && sameWakes) continue;
			// One that never went out still may, as itself.
			if (its_wake !== undefined && its_wake.state !== "sent" && sameWakes) {
				its_wake.state = "ready";
				continue;
			}
			// A wake for it may lie in the seat's queue, or was answered with nothing: this is another attempt.
			work.attempt++;
			settle(team, work.seat, "undelivered");
			wake(team, work);
		}
	}
	if (its.finish?.state !== "overtaken") return;
	its.finish = null;
	askFacilitator(team, "Your answer came too late to be posted. Look again and finish.");
}

/** What someone is to a team: who started it, a manager of its channel, or anybody else who may write there. */
export type Standing = "starter" | "manager" | "writer";
const answersForIt = (standing: Standing) => standing === "starter" || standing === "manager";

/**
 * Has a paused team go on. `lost`: the rights lacking now. For someone else's, whoever has it go on answers: what that
 * person wrote is theirs from here on, and the record says so. But only for what they were shown; else it stays paused,
 * and shows it. A team that did much work may do as much again.
 */
export function resume(
	team: Team,
	by: Person,
	standing: Standing,
	lost: readonly Lost[],
): { readonly done: true } | Refused {
	const its = team.team;
	if (!answersForIt(standing)) return refused("not-theirs");
	if (its.outcome !== "none") return refused("over");
	const own = lost.filter(({ person }) => person === its.startedBy.person);
	const isShown = ({ person, right, seat }: Lost) =>
		team.events.some(
			(each) => each.open && each.about === `right-lost:${right}` && each.seat === seat && each.person === person,
		);
	if (own.length > 0 || !lost.every(isShown)) {
		pauseFor(team, lost);
		return refused("right-lost");
	}
	for (const each of team.events) if (each.about.startsWith("right-lost:")) each.open = false;
	// Also of what is over: the facilitator gets it again.
	for (const work of team.works) {
		const gone = work.authors.filter(({ person }) => lost.some((each) => each.person === person));
		if (gone.length === 0) continue;
		work.authors = work.authors.filter((each) => !gone.includes(each));
		for (const { person, name } of gone)
			note(team, "vouched", work.seat, { person, who: name, work: work.n, by: named(by) });
	}
	for (const each of team.said) {
		if (each.vouchedBy !== null || !lost.some(({ person }) => person === each.by.person)) continue;
		each.vouchedBy = named(by);
		note(team, "vouched", FACILITATOR, { person: each.by.person, who: each.by.name, by: named(by) });
	}
	Object.assign(its, { dispatch: "open", pausedBy: null, pausedWhy: "", pausedAt: NEVER });
	const used = isMuch(team) ? `after ${its.assigned} pieces of work and ${its.turns} turns` : "";
	if (used !== "") Object.assign(its, { assigned: 0, turns: 0 });
	note(team, "resumed", "", { by: named(by), text: used });
	goOn(team);
	return { done: true };
}

/**
 * Lets a seat go on after someone looked at what holds it: not while it still does, and what somebody said to it from
 * outside only on the word of who answers for the team, or whoever said it could approve it themselves.
 */
export function review(
	team: Team,
	name: string,
	by: Person,
	standing: Standing,
	{ main, away }: Pick<World, "main" | "away">,
): { readonly done: true } | Refused {
	const seat = seatNamed(team, name);
	if (seat === undefined) return refused("no-such-seat");
	if (team.team.outcome !== "none") return refused("over");
	const its = away.find((each) => each.seat === name);
	if (its !== undefined) return refused(`seat-${its.why}`);
	if (seat.setup !== "ready") return refused("not-ready");
	if (main !== seat.conversation) return refused("main-changed");
	const heard = team.events.some((each) => each.open && each.seat === name && each.about === "outside-input");
	if (heard && !answersForIt(standing)) return refused("not-theirs");
	// Somebody else was given the files since.
	const again = team.works.filter((work) => isOf(work, seat) && work.state === "stopped");
	if (again.some(({ writes }) => writes) && isWriting(team, seat)) return refused("second-writer");
	const seen = team.events.filter(
		(each) => each.open && each.seat === name && [...HOLDS, ...TRIES].includes(each.about),
	);
	note(team, "reviewed", name, {
		by: named(by),
		text: seen.map(({ about, who }) => `${about} ${who}`.trim()).join("\n"),
	});
	settle(team, name, ...HOLDS, ...TRIES);
	for (const work of again) Object.assign(work, { state: "queued", endedAt: NEVER });
	// Still at something: once that is over it is reminded, as if for the first time.
	for (const work of team.works) if (isOf(work, seat) && work.state === "claimed") work.remindedAt = NEVER;
	// Its turn is over, or its worker gone for good: nothing brings this on any more.
	if (seat.now === "idle") putBack(team, seat.session);
	goOn(team);
	return { done: true };
}

export function cancel(team: Team, by: Person): { readonly done: true } | Refused {
	const its = team.team;
	if (its.outcome !== "none" && its.outcome !== "unconfirmed") return refused("over");
	settle(team, FACILITATOR, "answer-unconfirmed");
	Object.assign(its, { outcome: "cancelled", endedBy: { person: by.person, name: by.name }, endedAt: team.now });
	for (const work of team.works) if (isOut(work) || work.state === "stopped") end(team, work, "cancelled");
	if (its.finish?.state === "accepted") its.finish = { ...its.finish, state: "overtaken" };
	for (const each of team.questions) if (each.state === "open") each.state = "closed";
	return { done: true };
}

/** These seats were asked to stop, and nobody knows that they did. `who`: what is known to go on. */
export function unstopped(team: Team, seats: readonly { readonly seat: string; readonly who: string }[]): void {
	for (const { seat, who } of seats) attend(team, "stop-unconfirmed", seat, { who });
}

/**
 * Takes a seat's authority away. `again`: another session is to take its place, and its open work waits for that one. A
 * result that is held is set aside: nobody is left whose looking could let it go.
 */
export function retire(team: Team, name: string, by: Person, again: boolean): { readonly done: true } | Refused {
	const old = seatNamed(team, name);
	if (old === undefined) return refused("no-such-seat");
	if (team.team.outcome !== "none") return refused("over");
	// Two would write at once.
	if (again && old.now !== "idle" && team.works.some((work) => isOf(work, old) && work.writes && isBusy(team, name)))
		return refused("still-at-work");
	old.retired = true;
	note(team, "retired", name, { by: named(by), text: again ? "again" : "" });
	settle(team, name, ...HOLDS, ...TRIES, "not-ready", "seat-uncertain", "asks");
	const left = team.works.filter((work) => isOf(work, old) && (isOut(work) || work.state === "stopped"));
	const released = new Set(left.filter(({ state }) => state !== "waiting").map(({ batch }) => batch));
	const generation = old.generation + 1;
	if (again) team.seats.push({ ...newSeat(old), generation });
	for (const work of left) {
		if (work.state === "held") {
			const text = textOf(team, work.n);
			note(team, "aside", name, { work: work.n, attempt: work.attempt, text: text.result });
			text.result = "";
			work.version = "";
		}
		team.wakes = team.wakes.filter((each) => each.work !== work.n);
		if (!again) {
			end(team, work, "cancelled");
			dropWaiting(team, work.n);
			continue;
		}
		const state = work.state === "waiting" ? "waiting" : "queued";
		Object.assign(work, { generation, state, attempt: work.attempt + 1, claimedAt: NEVER, endedAt: NEVER });
	}
	const last = again && name === FACILITATOR ? left.at(-1) : undefined;
	if (last !== undefined) {
		// Another session than the one that was given what is in.
		last.inputs = notGiven(team, { seat: name, generation: 0 });
		last.authors = together(last.authors, authorsOf(team, last.inputs));
	}
	if (team.team.finish?.state === "accepted" && old.role === FACILITATOR)
		team.team.finish = { ...team.team.finish, state: "overtaken" };
	// What only waited is told of as the batch it waited for is over.
	if (!again) for (const batch of released) batchOver(team, batch);
	return { done: true };
}

export function newSeat({
	seat,
	role,
	handle,
	handleName,
	instructions,
	briefVersion,
	model,
}: Pick<Seat, "seat" | "role" | "handle" | "handleName" | "instructions" | "briefVersion" | "model">): Seat {
	return {
		seat,
		generation: 1,
		role,
		handle,
		handleName,
		instructions,
		briefVersion,
		model,
		session: NOBODY,
		conversation: "",
		setup: "unmade",
		retired: false,
		readyOn: "",
		heardUpTo: 0,
		stops: 0,
		now: "idle",
		toldAt: NEVER,
		toldTo: "",
	};
}

/** What a message to a team answers: its question, and the option that was pressed, "" for words. */
export type Answers = { readonly id: number; readonly option: string };

/** Why the team can't get a message now; undefined: it can. `who`: who answered its question first. */
export function deaf(
	team: Team,
	goal: number,
	answers: Answers | null,
): (Refused & { readonly who: string }) | undefined {
	const no = (why: string, who = "") => ({ ...refused(why), who });
	const its = team.team;
	if (its.outcome !== "none" || its.goal !== goal) return no("over");
	if (its.wokenAt === NEVER) return no("not-ready");
	if (answers === null) return undefined;
	const question = team.questions.find(({ id }) => id === answers.id);
	if (question === undefined) return no("no-such-question");
	if (question.state !== "open") return no(question.state, question.answeredBy?.name);
	const { option } = answers;
	return option === "" || question.options.some(({ id }) => id === option) ? undefined : no("no-such-option");
}

/** A person wrote message `n` to the team, or answered its question with it. What refuses it is asked first (`deaf`). */
export function said(team: Team, by: Person, n: number, words: string, answers: Answers | null = null): void {
	team.team.input = n;
	team.said.push({ n, by: named(by), at: team.now, vouchedBy: null, text: words });
	const question = team.questions.find(({ id }) => id === answers?.id);
	if (question !== undefined && answers !== null)
		Object.assign(question, {
			state: "answered",
			answeredBy: named(by),
			option: answers.option,
			answer: n,
			answeredAt: team.now,
		});
	askFacilitator(team, "");
}

/** Compares the record with what the server looked up as it started; from then on it counts. */
export function reconciled(
	team: Team,
	mains: Readonly<Record<SessionId, string | null>>,
	{ boot, lost, away }: Omit<World, "main">,
): void {
	if (lost.length > 0) pauseFor(team, lost);
	awaySeen(team, away);
	interrupted(team);
	for (const { session, seat, conversation, retired, setup } of team.seats) {
		if (retired || setup !== "ready") continue;
		if (away.some((each) => each.seat === seat) || mains[session] === conversation) continue;
		pause(team, null, "main-changed");
		hold(team, "main-changed", seat);
	}
	// The workers of another start of the server went with it.
	if (team.team.recheckedBy !== boot)
		for (const seat of team.seats) if (seat.session !== NOBODY) withoutWorker(team, seat);
	settle(team, "", "not-rechecked");
	team.team.recheckedBy = boot;
	goOn(team, true);
}

/** Whether a wake may go out now. */
export function mayWake(team: Team, { work: n, attempt }: Attempt, boot: string): boolean {
	const its = team.wakes.find((each) => each.work === n);
	const work = team.works.find((each) => each.n === n);
	return (
		team.team.recheckedBy === boot &&
		team.team.outcome === "none" &&
		its?.state === "ready" &&
		its.attempt === attempt &&
		work !== undefined &&
		seatNamed(team, work.seat)?.setup === "ready"
	);
}

const wakeOf = ({ wakes }: Team, { work, attempt }: Attempt) =>
	wakes.find((each) => each.work === work && each.attempt === attempt);

/**
 * A wake is on its way from here on: it is written down before it goes, since the seat may have claimed and be done before
 * the sending is over. False: it may not go.
 */
export function woken(team: Team, its: Attempt, boot: string): boolean {
	const wake = wakeOf(team, its);
	if (wake === undefined || !mayWake(team, its, boot)) return false;
	Object.assign(wake, { state: "sent", at: team.now });
	return true;
}

/** A wake can't go out as things are: it makes room for those that can. */
export function wakeHeld(team: Team, its: Attempt): void {
	const wake = wakeOf(team, its);
	if (wake?.state === "ready") wake.state = "held";
}

/** A wake couldn't be sent: a person sees it, and nothing else waits for it. */
export function undelivered(team: Team, its: Attempt, why: string): void {
	const wake = wakeOf(team, its);
	if (wake?.state !== "ready" && wake?.state !== "sent") return;
	Object.assign(wake, { state: "failed", at: team.now });
	attend(team, "undelivered", team.works.find(({ n }) => n === its.work)!.seat, { who: why });
}

/** A session of the team's was removed for good: its seat says so, whether or not anybody still sat there. */
export function sessionGone(team: Team, session: SessionId): void {
	const seat = team.seats.find((each) => each.session === session);
	if (seat === undefined) return;
	seat.setup = "gone";
	if (seat.retired || team.team.outcome !== "none") return;
	settle(team, seat.seat, "not-ready", "seat-uncertain", "asks");
	hold(team, "seat-gone", seat.seat);
}

/** What a seat's worker may have done in its name. */
export type SeatActs = {
	readonly claim: null;
	readonly submit: Parameters<typeof submit>[2];
	readonly block: Parameters<typeof block>[2];
	readonly assign: Parameters<typeof assign>[2];
	readonly ask: Parameters<typeof ask>[2];
	readonly finish: Parameters<typeof finish>[2];
	readonly answered: End;
};

/** Does `act` for whoever called from `session`: who that is comes first, and what is refused is written down too. */
export function bySeat<A extends keyof SeatActs>(
	team: Team,
	session: SessionId,
	proof: Proof,
	world: World,
	act: A,
	args: SeatActs[A],
): object {
	const seat = admitted(team, session, proof, world);
	if ("refused" in seat) {
		note(team, `refused:${act}:${seat.refused}`, "", { who: session });
		if (isPassing(seat.refused)) putBack(team, session);
		// Nobody may post it any more: it isn't left as one that may still come.
		return act === "answered" && !["none", "posted"].includes(unanswered(team, session, (args as End).first).state)
			? { state: "unconfirmed" }
			: seat;
	}
	const all: { readonly [K in keyof SeatActs]: (args: SeatActs[K]) => object } = {
		claim: () => claim(team, seat, proof, world),
		submit: (its) => submit(team, seat, its, world),
		block: (its) => block(team, seat, its, world),
		assign: (its) => assign(team, seat, its, world),
		ask: (its) => ask(team, seat, its, world),
		finish: (its) => finish(team, seat, its, world),
		answered: (its) => answered(team, seat, its, world),
	};
	const done = all[act](args) as object | Refused;
	if ("refused" in done) {
		const why = String(done.refused);
		note(team, `refused:${act}:${why}`, seat.seat);
		if (isPassing(why)) putBack(team, session);
	}
	return done;
}
