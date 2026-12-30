// Starting a team: a message that names two or three handles, and the sessions of its seats, one for each handle and one
// for the facilitator. Effects over a `TeamKickoff`, which the server makes for one person's call (`team-kickoff.ts`).
// Nothing a person or an agent reaches starts one yet.
//
// Everything is checked first, and a refusal stores nothing. From then on the call answers the message's number, as that of
// a run does: every step is written down before the next, so whatever ends in between leaves a seat that isn't ready, which
// shows, and to which nothing goes.
import {
	BACKGROUND_CONTEXT,
	isChordError,
	reportError,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { denial, refusal, type RoamError } from "../../shared/roam.ts";
import { wordsOf } from "./agent-text.ts";
import type { Author } from "./contract.ts";
import { FACILITATOR_BRIEF } from "./facilitator-brief.ts";
import { messages } from "./messages.ts";
import { ChannelLog, type NewMessage, readable, requestOf, told } from "./posting.ts";
import { background, reported } from "./reported.ts";
import type { NotBegun } from "./run-rows.ts";
import type { Form } from "./settings.ts";
import { alreadyStarted, cut, handlesIn, Kickoff, labelled, type Ready, sessionName } from "./starting.ts";
import type { ActArgs, TeamActs, TeamBeginning } from "./team-rows.ts";
import {
	FACILITATOR,
	type Person as Named,
	type Seat,
	seatNamed,
	sessionsLeft,
	type Standing,
	type Team,
	type World,
} from "./team-rules.ts";

type Person = Extract<Author, { kind: "person" }>;
type SeatPlan = TeamBeginning["seats"][number];

/** A session that may be one of a seat's, though nobody wrote that down. */
export type Stray = { readonly session: SessionId; readonly name: string };

export class TeamKickoff extends Context.Service<
	TeamKickoff,
	{
		/** This start of the server, once it has seen to what the one before it left. */
		readonly boot: Effect.Effect<string, RoamError>;
		/** Whether the channel is a Global one, and what it gets of answers. */
		readonly channel: Effect.Effect<{ readonly isGlobal: boolean; readonly form: Form }, RoamError>;
		/** What new sessions in `place` start with, and whether people from there see them. */
		defaults(
			place: WorkspaceId,
		): Effect.Effect<{ readonly model: ModelChoice | null; readonly shared: boolean }, RoamError>;
		isOffered(place: WorkspaceId, model: ModelChoice): Effect.Effect<boolean, RoamError>;
		/** Stores the message and its team at once; answers its number, or why there is none. `sent`: it was before. */
		begin(
			message: NewMessage,
			beginning: TeamBeginning,
		): Effect.Effect<number | NotBegun | { readonly sent: number }, RoamError>;
		team(root: number): Effect.Effect<Team | null, RoamError>;
		act<A extends keyof TeamActs>(
			root: number,
			act: A,
			args: ActArgs<A>,
		): Effect.Effect<ReturnType<TeamActs[A]> | null, RoamError>;
		/** Makes a session as the caller, by their own rights. */
		makeSession(place: WorkspaceId, name: string, model: ModelChoice | null): Effect.Effect<SessionId, RoamError>;
		/** Has a session have these very instructions, whatever others it has, as the caller. */
		instruct(session: SessionId, name: string, text: string): Effect.Effect<void, RoamError>;
		/** The session's main conversation; null: it has none in time. */
		main(session: SessionId): Effect.Effect<string | null, RoamError>;
		/** Takes away what making the session gave the caller: on its agent and its instructions, or on itself. */
		giveBack(session: SessionId, on: "things" | "session"): Effect.Effect<void, RoamError>;
		/** Whether the caller has nothing left there that making it gave them. */
		isBare(session: SessionId): Effect.Effect<boolean, RoamError>;
		/** What the caller lacks to have the seat of `session` work: `make`, `send` or `request`; null: nothing. */
		lacks(place: WorkspaceId, session: SessionId): Effect.Effect<string | null, RoamError>;
		/** Has the keeper follow where the sessions of the thread's team are. */
		follow(root: number): Effect.Effect<void, RoamError>;
		/** How the team stands with Pi now: this start of the server, rights lacking, seats away, main conversations. */
		look(
			team: Team,
		): Effect.Effect<Omit<World, "main"> & { readonly mains: Record<SessionId, string | null> }, RoamError>;
		/** Opens a team whose answer wasn't confirmed again; answers why it didn't, "" for nothing. */
		reopen(root: number, args: ActArgs<"reopen">): Effect.Effect<string, RoamError>;
		/** What the caller is to the team: who started it, a manager of the channel, or anybody else who may write there. */
		standing(team: Team): Effect.Effect<Standing, RoamError>;
		/** Stops the seat's session and its helpers, as the caller; null: it is idle. Else what is known to go on. */
		stop(root: number, seat: Seat): Effect.Effect<{ readonly seat: string; readonly who: string } | null, RoamError>;
		/** How many sessions may work in the channel at once. */
		readonly cap: number;
		/** Those of `sessions` that are there, by their names. */
		names(sessions: readonly SessionId[]): Effect.Effect<readonly Stray[], RoamError>;
		/** The caller's own sessions in `place` of these names, made since `since`, that no thread knows. */
		strays(place: WorkspaceId, names: readonly string[], since: number): Effect.Effect<readonly Stray[], RoamError>;
	}
>()("regolith.channels/TeamKickoff") {}

export type TeamPost = {
	readonly root: number;
	readonly parts: readonly SendPart[];
	readonly requestId?: string | undefined;
};

/** Refuses a channel whose readers may not all have what a team says. */
const mayHaveTeams = Effect.gen(function* () {
	const { isGlobal, form } = yield* (yield* TeamKickoff).channel;
	if (isGlobal) return yield* refusal("channels: a team in Global", { message: messages.message("teamInGlobal") });
	if (form === "link")
		return yield* refusal("channels: a team where answers are links", {
			message: messages.message("teamAnswersLink"),
		});
	return;
});

/** Refuses a project whose new sessions are Private: whoever makes one there loses it as they give their own rights back. */
const mayShare = Effect.fnUntraced(function* (place: WorkspaceId) {
	if (!(yield* (yield* TeamKickoff).defaults(place)).shared)
		return yield* refusal("channels: a team where new sessions are Private", {
			message: messages.message("teamPrivate"),
		});
	return;
});

/** Posts `by`'s message with the team it starts, and makes the team's sessions; answers the message's number. */
export const startTeam = Effect.fnUntraced(function* (by: Person, { root, parts, requestId }: TeamPost) {
	const log = yield* ChannelLog;
	const request = requestOf(requestId, ["team", root, parts]);
	const sent = yield* log.sent(by, request);
	if (sent !== null) return sent.n;
	yield* readable(parts);
	// By their ids, not as they are named: nobody is first.
	const handles = handlesIn(parts).toSorted();
	if (handles.length < 2 || handles.length > 3)
		return yield* refusal("channels: a team of two or three", { message: messages.message("teamSize") });
	yield* mayHaveTeams;
	const [kickoff, teams] = [yield* Kickoff, yield* TeamKickoff];
	const members = yield* Effect.forEach(handles, (handle) => kickoff.ready(handle, parts));
	const { place, cap } = members[0]!;
	yield* mayShare(place);
	const { model } = yield* teams.defaults(place);
	if (model === null || !(yield* teams.isOffered(place, model)))
		return yield* refusal("channels: no model for a facilitator", { message: messages.message("teamNoModel") });
	const boot = yield* teams.boot;
	const seats = [facilitator(model), ...members.map(member)];
	const message: NewMessage = {
		root,
		author: by,
		kind: "said",
		parts: members.reduce(labelled, parts),
		audience: "everyone",
		answer: null,
		pressed: null,
		request,
	};
	return yield* Effect.gen(function* () {
		const startedBy = { person: by.person, name: by.name };
		const n = yield* teams.begin(message, { project: place, startedBy, deadline: NO_END, boot, seats, cap });
		if (typeof n === "object") return n.sent;
		if (typeof n === "string") return yield* notBegun(n, root, seats.length, cap);
		yield* told(log, n, true);
		yield* Effect.forEach(seats, ({ seat }) => setUp(root === 0 ? n : root, seat, null, parts), { discard: true });
		yield* setOff(root === 0 ? n : root);
		return n;
	}).pipe(background);
});

const NO_END = 0 as TeamBeginning["deadline"];

const facilitator = (model: ModelChoice): SeatPlan => ({
	seat: FACILITATOR,
	role: FACILITATOR,
	handle: "",
	handleName: "Facilitator",
	instructions: FACILITATOR_BRIEF.text,
	briefVersion: FACILITATOR_BRIEF.version,
	model,
});
const member = ({ handle, name, brief, model }: Ready): SeatPlan => ({
	seat: handle,
	role: "member",
	handle,
	handleName: name,
	instructions: brief.instructions,
	briefVersion: 0,
	model,
});

function notBegun(why: NotBegun, root: number, seats: number, cap: number) {
	switch (why) {
		case "no-thread":
			return refusal(`channels: no thread ${root}`, { message: messages.message("threadGone") });
		case "full":
			return refusal("channels: too few places for a team", { message: messages.message("teamFull", seats, cap) });
		default:
			return refusal("channels: a thread with work", { message: messages.message("threadHasRun") });
	}
}

/** What a seat's session is called: whose it is, and what the message says first. */
const titleOf = ({ handleName }: Pick<Seat, "handleName">, parts: readonly SendPart[]) =>
	cut(`${handleName}: ${sessionName(parts, "team")}`);

/** Why a seat isn't ready, in one word. `unmade`: it is known that it has no session. */
type Why = { readonly why: string; readonly unmade: boolean };
const because = (why: string): Why => ({ why, unmade: false });

/** Brings seat `name` as far as it goes. Whatever fails, it ends as ready or as one that shows why it isn't. */
const setUp = Effect.fnUntraced(function* (root: number, name: string, anew: Named | null, parts: readonly SendPart[]) {
	const teams = yield* TeamKickoff;
	const begun = yield* teams.act(root, "making", [name, anew]);
	// Somebody else is at it, or the team is over.
	if (begun === null || "refused" in begun) return;
	const why = yield* steps(root, name, parts).pipe(
		Effect.catchCause((cause) =>
			whyOf(Option.getOrUndefined(Cause.findErrorOption(cause))?.cause ?? Cause.squash(cause)),
		),
	);
	if (why !== null) yield* teams.act(root, "notReady", [name, why.why, why.unmade]);
}, reportedAs("a seat that isn't ready"));

function reportedAs(what: string) {
	return <R>(effect: Effect.Effect<void, RoamError, R>) => reported(what, effect);
}

const isRefusal = (cause: unknown) => isChordError(cause, "forbidden") || isChordError(cause, "invalid");

/** What a failure is to a reader: a refusal is an answer, anything else is reported. */
const whyOf = (cause: unknown) =>
	Effect.sync(() => {
		if (isRefusal(cause)) return because("refused");
		reportError("channels: the making of a team's seat", cause, BACKGROUND_CONTEXT);
		return because("interrupted");
	});

const steps = Effect.fnUntraced(function* (root: number, name: string, parts: readonly SendPart[]) {
	const teams = yield* TeamKickoff;
	const look = Effect.map(teams.team(root), (team) => {
		const seat = team === null ? undefined : seatNamed(team, name);
		return team === null || seat === undefined ? null : { place: team.team.project, seat };
	});
	const before = yield* look;
	if (before === null) return null;
	const { place, seat: plan } = before;
	if (plan.setup === "making") {
		const made = yield* teams.makeSession(place, titleOf(plan, parts), plan.model as ModelChoice | null).pipe(
			// Refused, there is none. Anything else leaves it open whether there is.
			Effect.catchIf(
				({ cause }) => isRefusal(cause),
				() => Effect.succeed(null),
			),
		);
		if (made === null) return { why: "refused", unmade: true };
		// Before anything else can fail: a session no seat knows would be nobody's.
		if ((yield* teams.act(root, "linked", [name, plan.generation, made])) !== true)
			reportError(`channels: a team's session ${made} that no seat waits for`, undefined, BACKGROUND_CONTEXT);
	}
	const seat = (yield* look)?.seat;
	// Ready, or gone or replaced meanwhile.
	if (seat?.setup !== "made") return null;
	const { session, handle, handleName, instructions } = seat;
	if (yield* (yield* Kickoff).isArchived(session)) return because("archived");
	// Before its worker starts: that comes with the first message to it.
	yield* teams.instruct(session, handle === "" ? handleName : `@${handleName}`, instructions);
	const conversation = yield* teams.main(session);
	if (conversation === null) return because("no-main-conversation");
	// The session's last: once it is gone they could take no other.
	yield* teams.giveBack(session, "things");
	yield* teams.giveBack(session, "session");
	if (!(yield* teams.isBare(session))) return because("rights-kept");
	const right = yield* teams.lacks(place, session);
	if (right !== null) return because(`right-lost:${right}`);
	yield* teams.act(root, "ready", [name, conversation]);
	return null;
});

/**
 * Has the team of thread `root` begin once every seat is ready: its facilitator is woken for the goal, which the message
 * says. Looked at once more before that: whoever started it may have got rights of their own on a seat since.
 */
const setOff = Effect.fnUntraced(function* (root: number) {
	const teams = yield* TeamKickoff;
	const team = yield* teams.team(root);
	if (team === null || team.team.outcome !== "none" || team.team.wokenAt !== 0) return;
	const seats = team.seats.filter(({ retired }) => !retired);
	if (seats.some(({ setup }) => setup !== "ready")) return;
	for (const { seat, session } of seats) {
		if (yield* teams.isBare(session)) continue;
		yield* Effect.andThen(teams.giveBack(session, "things"), teams.giveBack(session, "session")).pipe(Effect.ignore);
		if (yield* teams.isBare(session)) continue;
		yield* teams.act(root, "attend", ["rights-kept", seat]);
		return;
	}
	// As it is stored, with each handle by the name it had.
	const goal = wordsOf(yield* (yield* Kickoff).words(team.team.startedWith));
	yield* teams.act(root, "go", [goal]);
	yield* teams.follow(root);
}, reportedAs("a team that couldn't begin"));

/** The team of thread `root`, for `by`, who started it. */
const theirs = Effect.fnUntraced(function* (root: number, by: Author) {
	const teams = yield* TeamKickoff;
	// What the last server left shows only then.
	yield* teams.boot;
	const team = yield* teams.team(root);
	if (team === null) return yield* refusal("channels: no team here", { message: messages.message("threadGone") });
	const { startedBy, outcome } = team.team;
	if (by.kind !== "person" || by.person !== startedBy.person)
		return yield* denial("channels: another person's team", {
			message: messages.message("notYoursToRetry", startedBy.name),
		});
	if (outcome !== "none")
		return yield* refusal("channels: a team that is over", { message: messages.message("teamOver") });
	return team;
});

/** Has the team of thread `root` go on after an answer that wasn't confirmed, for `by`, whoever may write there. */
export const openAgain = Effect.fnUntraced(function* (root: number, by: Author) {
	const teams = yield* TeamKickoff;
	const team = yield* teams.team(root);
	if (by.kind !== "person" || team === null)
		return yield* refusal("channels: no team here", { message: messages.message("noTeam") });
	const { mains, ...world } = yield* teams.look(team);
	const why = yield* teams.reopen(root, [{ person: by.person, name: by.name }, mains, world]).pipe(background);
	if (why === "full") {
		const seats = team.seats.filter(({ retired }) => !retired).length;
		return yield* refusal("channels: too few places for a team", {
			message: messages.message("teamFull", seats, teams.cap),
		});
	}
	if (why === "right-lost")
		return yield* denial("channels: a right the team needs is lost", {
			message: messages.message("teamLacksRights"),
		});
	if (why !== "")
		return yield* refusal(`channels: the team can't go on: ${why}`, { message: messages.message("teamOver") });
	return yield* teams.follow(root);
});

/** Whether it is open if `seat` has a session, and shows. */
const isUncertain = ({ events }: Team, { seat, setup }: Seat) =>
	setup === "making" && events.some((each) => each.open && each.about === "seat-uncertain" && each.seat === seat);

/**
 * Goes on with the seats of thread `root`'s team that aren't ready, for `by`, each with the session it has. `anew`: the
 * seats that may get another session though one may have been made; the others of which that isn't known stay as they are.
 */
export const tryTeamAgain = Effect.fnUntraced(function* (root: number, by: Author, anew: readonly string[] = []) {
	const team = yield* theirs(root, by);
	const [kickoff, teams] = [yield* Kickoff, yield* TeamKickoff];
	const open = team.seats.filter(({ retired, setup }) => !retired && setup !== "ready" && setup !== "gone");
	const parts = yield* kickoff.words(team.team.startedWith);
	if (open.length === 0) {
		// Ready, and not begun: something was in the way.
		if (team.team.wokenAt !== 0) return yield* alreadyStarted;
		return yield* setOff(root).pipe(background);
	}
	const those = open.filter((seat) => !isUncertain(team, seat) || anew.includes(seat.seat));
	if (those.length === 0)
		return yield* refusal("channels: a session that may be there", { message: messages.message("seatUncertain") });
	yield* mayHaveTeams;
	if (those.some(({ setup }) => setup !== "made")) yield* mayShare(team.team.project);
	for (const { setup, model, handleName } of those)
		if (setup !== "made" && model !== null && !(yield* teams.isOffered(team.team.project, model as ModelChoice)))
			return yield* refusal("channels: a seat's model isn't offered", {
				message: messages.message("modelGone", handleName),
			});
	const startedBy = team.team.startedBy;
	return yield* Effect.forEach(
		those,
		(seat) => setUp(root, seat.seat, anew.includes(seat.seat) ? startedBy : null, parts),
		{ discard: true },
	).pipe(Effect.andThen(setOff(root)), background);
});

/**
 * The sessions made for no seat, and those that may have been made for the seats of which that isn't known, for `by`, who started the team and may
 * remove them: their own, by the name such a session gets, and known to no thread.
 */
export const straysOf = Effect.fnUntraced(function* (root: number, by: Author) {
	const team = yield* theirs(root, by);
	const teams = yield* TeamKickoff;
	const noted = sessionsLeft(team);
	const left = yield* teams.names(noted);
	for (const session of noted)
		if (!left.some((each) => each.session === session)) yield* teams.act(root, "leftGone", [session]);
	const uncertain = team.seats.filter((seat) => !seat.retired && isUncertain(team, seat));
	if (uncertain.length === 0) return left;
	const parts = yield* (yield* Kickoff).words(team.team.startedWith);
	const names = uncertain.map((seat) => titleOf(seat, parts));
	const found = yield* teams.strays(team.team.project, names, team.team.startedAt);
	return [...left, ...found.filter(({ session }) => !noted.includes(session))];
});
