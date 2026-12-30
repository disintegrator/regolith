// Where a team stands, as one word for its card: the record keeps the facts apart, and a person reads one of them first.
// Pure.
import type { TeamCard } from "./contract.ts";

export type TeamStanding =
	| "checking"
	| "could-not-start"
	| "needs-you"
	| "paused"
	| "starting"
	| "working"
	| "partial"
	| "done"
	| "failed"
	| "ended";

/** What waits for a person, and isn't only told once a team is over. */
export const waitsFor = ({ attention }: TeamCard) => attention.filter(({ about }) => about !== "stop-unconfirmed");

export function standingOf(card: TeamCard): TeamStanding {
	switch (card.outcome) {
		case "complete":
			return "done";
		case "partial":
			return "partial";
		case "failed":
			return "failed";
		case "cancelled":
			return "ended";
		case "unconfirmed":
			return "needs-you";
		case "none":
	}
	if (!card.rechecked) return "checking";
	if (card.wokenAt === 0 && (card.setup.failed.length > 0 || waitsFor(card).length > 0)) return "could-not-start";
	if (waitsFor(card).length > 0) return "needs-you";
	if (card.dispatch === "paused") return "paused";
	return card.wokenAt === 0 ? "starting" : "working";
}

/** Whether the team takes messages, and may be paused or ended. */
export const isGoing = ({ outcome }: Pick<TeamCard, "outcome">) => outcome === "none";
