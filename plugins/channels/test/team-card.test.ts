// What a card says of each thing that may be with a team, and what it never says. That a reader gets the card and nothing
// else is team-people.test.ts's.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { EpochMs, SessionId } from "@earendil-works/pi-roam/v1";
import type { ChannelId } from "../contract.ts";
import { cardOf } from "../team-card.ts";
import * as T from "../team-rules.ts";

const SAM = { person: "sam", name: "Sam" };
const at = (ms: number) => ms as EpochMs;
const SECRET = "SECRET";

/** A team of two members, all its private words `SECRET`. */
function team(more: Partial<T.Team["team"]> = {}): T.Team {
	const seat = (name: string) => ({
		...T.newSeat({
			seat: name,
			role: name === T.FACILITATOR ? name : "member",
			handle: name === T.FACILITATOR ? "" : name,
			handleName: name,
			instructions: SECRET,
			briefVersion: 1,
			model: { provider: SECRET, model: SECRET, thinking: SECRET },
		}),
		session: SECRET as SessionId,
		conversation: SECRET,
		readyOn: SECRET,
		setup: "ready",
	});
	return {
		now: at(100),
		team: {
			channel: "c" as ChannelId,
			root: 7,
			goal: 1,
			project: SECRET as never,
			startedWith: 7,
			startedBy: SAM,
			startedAt: at(1),
			goalAt: at(1),
			deadline: at(0),
			wokenAt: at(2),
			dispatch: "open",
			pausedBy: null,
			pausedWhy: SECRET,
			pausedAt: at(0),
			input: 7,
			outcome: "none",
			endedBy: null,
			endedAt: at(0),
			answer: 0,
			finish: null,
			recheckedBy: SECRET,
			assigned: 0,
			turns: 0,
			reminders: 0,
			...more,
		},
		seats: [T.FACILITATOR, "a", "b"].map(seat),
		works: [],
		texts: [{ n: 1, brief: SECRET, result: SECRET }],
		wakes: [],
		questions: [],
		said: [{ n: 8, by: { person: SECRET, name: SECRET }, at: at(3), vouchedBy: null, text: SECRET }],
		events: [],
	};
}
const work = (n: number, seat: string, state: string, more: Partial<T.Work> = {}): T.Work => ({
	n,
	seat,
	generation: 1,
	attempt: 1,
	state,
	purpose: `For ${seat}`,
	batch: 1,
	check: "",
	required: false,
	writes: false,
	inputs: [],
	input: 7,
	version: "",
	authors: [{ person: SECRET, name: SECRET }],
	releasedAt: at(10),
	claimedAt: at(state === "queued" ? 0 : 20),
	endedAt: at(0),
	remindedAt: at(0),
	...more,
});
let n = 0;
const event = (about: string, seat: string, more: Partial<T.Event> = {}): T.Event => ({
	n: ++n,
	about,
	seat,
	person: "",
	who: SECRET,
	by: null,
	work: 0,
	attempt: 0,
	open: true,
	text: SECRET,
	...more,
});

it("says who works on what, and a block at once, also one that is held", () => {
	const its = team();
	its.works = [
		work(1, T.FACILITATOR, "claimed", { purpose: "", batch: 0 }),
		work(2, "a", "claimed"),
		work(3, "b", "held"),
	];
	its.seats[1]!.now = "running";
	its.seats[1]!.toldAt = at(30);
	const card = cardOf(its);
	assert.deepEqual(card.now, { seat: "a", purpose: "For a" });
	assert.deepEqual(card.running, [{ seat: "a", since: 30 }]);
	assert.deepEqual(
		card.parts.map(({ seat, state, since }) => [seat, state, since]),
		[
			["a", "claimed", 20],
			["b", "blocked", 20],
		],
	);
	its.works[2]!.version = SECRET;
	assert.equal(cardOf(its).parts[1]!.state, "held", "a result that waits is no block");
});

it("says what waits for a person by a code, and of whom only who started it, and never what went wrong in Pi's words", () => {
	const its = team();
	its.seats[2]!.setup = "made";
	its.events = [
		event("outside-input", "a"),
		event("right-lost:send", "a", { person: "pat" }),
		event("right-lost:make", "", { person: "sam", who: "Sam" }),
		event("not-ready", "b"),
		event("undelivered", "a", { open: false }),
		event("session-left", "b"),
		event("something-new", "a"),
	];
	its.questions = [
		{
			id: 1,
			n: 9,
			text: "Which?",
			recommendation: "",
			options: [],
			state: "open",
			generation: 1,
			askedAt: at(5),
			answeredBy: null,
			option: "",
			answer: 0,
			answeredAt: at(0),
		},
	];
	const { attention, setup } = cardOf(its);
	assert.deepEqual(
		attention.map(({ id: _id, ...each }) => each),
		[
			{ about: "question", seat: T.FACILITATOR, text: "Which?" },
			{ about: "outside-input", seat: "a" },
			{ about: "right-lost", seat: "a" },
			{ about: "right-lost", seat: "", who: "Sam" },
		],
	);
	assert.deepEqual(setup, { ready: 2, of: 3, failed: [{ seat: "b", reason: "interrupted" }] });
});

it("says how it ended, what is missing, and when it began to write its answer; and nothing that is the team's alone", () => {
	const its = team({
		finish: { generation: 1, first: 9, input: 7, outcome: "partial", state: "accepted", at: at(50) },
	});
	its.works = [work(2, "a", "blocked", { check: "contrast", required: true, endedAt: at(40) })];
	its.events = [event("outside-input", "a"), event("not-ready", "b"), event("undelivered", "b"), event("aside", "a")];
	assert.equal(cardOf(its).writing, 50);
	Object.assign(its.team, { outcome: "partial", endedAt: at(60), answer: 12 });
	const card = cardOf(its);
	assert.deepEqual(
		[card.outcome, card.writing, card.answerAt, card.missing],
		["partial", 0, 12, [{ check: "contrast", why: "blocked", seat: "a" }]],
	);
	// Which sessions they are is said, as of a run: who may open one is the session's to say.
	const { sessions: _sessions, ...rest } = card;
	assert.ok(!JSON.stringify(rest).includes(SECRET), JSON.stringify(rest));
});
