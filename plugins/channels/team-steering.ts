// What people do with a team that is on its way: pause it, end it, and have it go on after something held it up. Effects
// over the `TeamKickoff` of one person's call.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import { denial, refusal } from "../../shared/roam.ts";
import type { Author } from "./contract.ts";
import { messages } from "./messages.ts";
import { background } from "./reported.ts";
import { openAgain, TeamKickoff, tryTeamAgain } from "./team-starting.ts";
import { isMuch, type Refused, type Seat, seatNamed, type Team } from "./team-rules.ts";

const teamFor = Effect.fnUntraced(function* (root: number, by: Author) {
	const team = yield* (yield* TeamKickoff).team(root);
	if (team === null || by.kind !== "person")
		return yield* refusal("channels: no team here", { message: messages.message("noTeam") });
	return { team, person: { person: by.person, name: by.name } };
});

const notTheirs = ({ team: { startedBy } }: Team) =>
	denial("channels: somebody else's team", { message: messages.message("notYourTeam", startedBy.name) });

/** Stops a seat, and says so where that can't be told. */
const stopped = Effect.fnUntraced(function* (root: number, seat: Seat) {
	const stop = (yield* TeamKickoff).stop(root, seat);
	return yield* Effect.orElseSucceed(stop, () => ({ seat: seat.seat, who: "" }));
});

/** Has the team hand out nothing more, or ends it; answers the names of the seats that may still be at work. */
export const holdTeam = Effect.fnUntraced(function* (root: number, how: "pause" | "end", by: Author) {
	const teams = yield* TeamKickoff;
	const { team, person } = yield* teamFor(root, by);
	if ((yield* teams.standing(team)) === "writer") return yield* notTheirs(team);
	// One whose answer wasn't confirmed can be ended too: nobody has to try again.
	const isOver = team.team.outcome !== "none" && !(how === "end" && team.team.outcome === "unconfirmed");
	if (isOver) return yield* refusal("channels: a team that is over", { message: messages.message("teamOver") });
	if (how === "pause") {
		yield* teams.act(root, "pause", [person]);
		return [];
	}
	return yield* Effect.gen(function* () {
		// First of all: whatever still runs brings in nothing from here on.
		yield* teams.act(root, "cancel", [person]);
		const seats = team.seats.filter(({ session }) => session !== "");
		const left = (yield* Effect.forEach(seats, (seat) => stopped(root, seat), {
			concurrency: "unbounded",
		})).filter((each) => each !== null);
		if (left.length > 0) yield* teams.act(root, "unstopped", [left]);
		// What making a session gave its maker goes back also where that was never finished.
		if (person.person === team.team.startedBy.person)
			for (const { session, setup } of team.seats)
				if (setup === "made")
					yield* Effect.andThen(teams.giveBack(session, "things"), teams.giveBack(session, "session")).pipe(
						Effect.ignore,
					);
		return left.map(({ seat }) => team.seats.find((each) => each.seat === seat)!.handleName);
	}).pipe(background);
});

/** Has the team go on, after what `id` of its card says, or whatever it stands still for. */
export const goOnTeam = Effect.fnUntraced(function* (root: number, id: number | undefined, by: Author) {
	const teams = yield* TeamKickoff;
	const { team, person } = yield* teamFor(root, by);
	if (team.team.outcome === "unconfirmed") return yield* openAgain(root, by);
	if (team.team.outcome !== "none")
		return yield* refusal("channels: a team that is over", { message: messages.message("teamOver") });
	// Not on its way yet: each session it lacks is made, also where one may be there that nobody wrote down.
	if (team.team.wokenAt === 0)
		return yield* tryTeamAgain(
			root,
			by,
			team.seats.map(({ seat }) => seat),
		);
	const standing = yield* teams.standing(team);
	const { mains, away, lost } = yield* teams.look(team);
	const event = id === undefined ? undefined : team.events.find((each) => each.open && each.n === id);
	// Somebody else was first.
	if (id !== undefined && event === undefined) return;
	const isPause = event === undefined || event.about.startsWith("right-lost:");
	const seat = event === undefined ? undefined : seatNamed(team, event.seat);
	if (!isPause && seat === undefined) return yield* noWayOn;
	const done = isPause
		? yield* teams.act(root, "resume", [person, standing, lost])
		: yield* teams.act(root, "review", [
				seat!.seat,
				person,
				standing,
				{ main: mains[seat!.session as SessionId] ?? null, away },
			]);
	if (done !== null && "refused" in done) return yield* whyNot(done, team);
	// The server paused it as the conversation changed, and for nothing else: whoever looked at that means the team.
	const isBack = team.team.pausedWhy === "main-changed" && lost.length === 0 && !isMuch(team);
	if (!isPause && team.team.dispatch === "paused" && isBack && standing !== "writer")
		yield* teams.act(root, "resume", [person, standing, lost]);
	return;
});

const noWayOn = Effect.fail(refusal("channels: nothing to do about this", { message: messages.message("noWayOn") }));

function whyNot({ refused }: Refused, team: Team) {
	const no = (
		key: "teamStillLost" | "seatStillAway" | "seatOtherConversation" | "filesTaken" | "teamOver" | "noWayOn",
	) => refusal(`channels: the team can't go on: ${refused}`, { message: messages.message(key) });
	switch (refused) {
		case "not-theirs":
			return notTheirs(team);
		case "right-lost":
			return no("teamStillLost");
		case "seat-archived":
		case "seat-moved":
			return no("seatStillAway");
		case "main-changed":
			return no("seatOtherConversation");
		case "second-writer":
			return no("filesTaken");
		case "over":
			return no("teamOver");
		default:
			return no("noWayOn");
	}
}
