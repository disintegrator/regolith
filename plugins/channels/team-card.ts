// What a channel's readers are told of a team, worked out from its record. Whatever isn't named here stays with the team:
// briefs, results, why somebody is blocked, instructions, sessions, and what went wrong in Pi's own words. Reasons are
// codes, which the page has the words for. Pure.
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import type { TeamCard } from "./contract.ts";
import { FACILITATOR, isMuch, missing, seatsAtWork, type Team } from "./team-rules.ts";

/** What may be said of an open event; everything else is for the team, or for who started it. */
const SHOWN = new Set([
	"asks",
	"outside-input",
	"stopped",
	"main-changed",
	"seat-archived",
	"seat-moved",
	"seat-gone",
	"undelivered",
	"unreachable",
	"unclaimed",
	"no-result",
	"answer-unconfirmed",
	"rights-kept",
	"not-rechecked",
	"no-facilitator",
	"stop-unconfirmed",
]);

/** Why a seat isn't ready, as `team-starting.ts` says it: anything else is kept back. */
const REASONS = new Set([
	"refused",
	"interrupted",
	"archived",
	"rights-kept",
	"no-main-conversation",
	"right-lost:make",
	"right-lost:send",
	"right-lost:request",
]);

export function cardOf(team: Team): TeamCard {
	const { team: its, seats, works, events, questions } = team;
	const current = seats.filter(({ retired }) => !retired);
	const members = current.filter(({ role }) => role !== FACILITATOR);
	const running = seatsAtWork(team).filter(({ now }) => now === "running");
	const parts = members.flatMap(({ seat }) => {
		const work = works.findLast((each) => each.seat === seat);
		if (work === undefined) return [];
		const { purpose, state, releasedAt, claimedAt, endedAt } = work;
		// A block is held as a result is, and told as what it is all the same.
		const isBlock = state === "held" && work.version === "";
		const since = [endedAt, claimedAt, releasedAt].find((at) => at !== 0) ?? its.goalAt;
		return [{ seat, purpose, state: isBlock ? "blocked" : state, since }];
	});
	const atWork = parts.filter(({ state }) => state === "claimed" || state === "queued");
	const [only, second] = atWork;
	const open = events.filter((each) => each.open);
	const question = questions.find(({ state }) => state === "open");
	return {
		root: its.root,
		startedWith: its.startedWith,
		startedBy: its.startedBy,
		goal: its.goal,
		seats: members.map(({ seat, handle, handleName }) => ({ seat, handle, name: handleName })),
		sessions: current.flatMap(({ seat, session }) => (session === "" ? [] : [{ seat, session }])),
		setup: {
			ready: seatsAtWork(team).length,
			of: current.length,
			failed: open
				.filter(({ about }) => about === "not-ready" || about === "seat-uncertain")
				.map(({ about, seat, who }) => ({
					seat,
					reason: about === "seat-uncertain" ? "uncertain" : REASONS.has(who) ? who : "interrupted",
				})),
		},
		wokenAt: its.wokenAt,
		rechecked: true,
		dispatch: its.dispatch === "paused" ? "paused" : "open",
		pausedBy: its.pausedBy,
		running: running.map(({ seat, toldAt }) => ({ seat, since: toldAt })),
		now: only !== undefined && second === undefined ? { seat: only.seat, purpose: only.purpose } : null,
		parts,
		writing: its.outcome === "none" && its.finish?.state === "accepted" ? its.finish.at : (0 as EpochMs),
		attention: [
			...(question === undefined
				? []
				: [{ id: -question.id, about: "question", seat: FACILITATOR, text: question.text }]),
			// Only as long as Resume has it go on: until then it may still finish by itself. No event has this number.
			...(its.outcome === "none" && its.dispatch === "paused" && isMuch(team)
				? [{ id: 0, about: "much-work", seat: "" }]
				: []),
			...open.flatMap(({ n, about, seat, person, who }) => {
				if (SHOWN.has(about)) return [{ id: n, about, seat }];
				if (!about.startsWith("right-lost:")) return [];
				return [{ id: n, about: "right-lost", seat, ...(person === its.startedBy.person ? { who } : {}) }];
			}),
		],
		// Written by the rules alone.
		outcome: its.outcome as TeamCard["outcome"],
		endedBy: its.endedBy,
		endedAt: its.endedAt,
		missing: missing(team),
		answerAt: its.answer,
	};
}
