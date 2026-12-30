// What a seat's worker tells the server and asks of it. Data only.
//
// A seat never says who it is. Its session is the link's; the conversation, the Stops, the inputs and the wakes it was
// given (`Proof`) are read by the worker's code, never from the model's arguments.
import {
	arr,
	bool,
	EpochMs,
	int,
	method,
	nullable,
	obj,
	oneOf,
	Server,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { channelsPlugin } from "./plugin.ts";

const WAKE = { goal: int(), work: int(), attempt: int() };

/** The input a seat is woken with. It says only that there is something: what, the seat has to claim. */
export const WakeEntry = channelsPlugin.entry<{
	readonly goal: number;
	readonly work: number;
	readonly attempt: number;
}>("team-wake");

/** What the worker's code read of the calling conversation as the model called a tool. */
export const Proof = obj({
	conversation: str(),
	/** Stops of the conversation, counted by Pi. */
	stops: int(),
	/** Inputs from outside the team after `heardUpTo`, a helper's too, oldest first. `entry` 0: it still waits in the queue. */
	heard: arr(obj({ entry: int(), by: str(), who: str() })),
	/** The newest entry read. */
	upTo: int(),
	/** The wakes its run was given. */
	wakes: arr(obj(WAKE)),
});
export type Proof = Static<typeof Proof>;

const WORK = { work: int(), attempt: int() };
const Given = arr(obj({ from: str(), version: str(), text: str() }));

const MEMBER = {
	...WORK,
	brief: str(),
	/** The check it does; "": none. */
	check: str(),
	/** Whether it may change files. */
	writes: bool(),
	/** The results it goes by, as they were handed in. */
	given: Given,
	/** It was given before. */
	duplicate: bool(),
};
/** What a member gets for a piece of work. */
export const MemberBrief = obj(MEMBER);

const FACILITATOR = {
	...WORK,
	goal: str(),
	brief: str(),
	given: Given,
	/** What people wrote to the team before this. */
	said: arr(str()),
	members: arr(obj({ name: str(), busy: bool() })),
	duplicate: bool(),
};
/** What the facilitator gets for a decision. */
export const FacilitatorBrief = obj(FACILITATOR);

export const StepGiven = obj({
	member: str(),
	purpose: str({ min: 1, max: 200 }),
	brief: str({ min: 1 }),
	check: str({ max: 200 }),
	required: bool(),
	writes: bool(),
});
const BATCH = { steps: arr(StepGiven, { max: 3 }), next: nullable(StepGiven) };
export const Batch = obj(BATCH);

export const Role = oneOf("facilitator", "member");
export type Role = Static<typeof Role>;
/** A seat as its worker needs it. `readyOn`: the worker its tools are on. */
export const MySeat = obj({ role: Role, heardUpTo: int(), retired: bool(), readyOn: str() });

const DONE = obj({ state: str() });

/** What a team asks people: with what it would do itself, and up to three answers to choose from, or none. */
const ASKED = { text: str(), recommendation: str(), options: arr(str(), { max: 3 }) };
export const Asked = obj(ASKED);
export const Outcome = oneOf("complete", "partial", "failed");

/** A seat's desk on the server: for that session's own worker, and the plugin's server code. */
export const SeatDesk = channelsPlugin.remote("seat-desk", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	/** Null: the session has no seat that is ready. */
	state: { seat: nullable(MySeat) },
	methods: {
		claim: method(Proof, obj({ ...FACILITATOR, ...MEMBER })),
		submit: method(obj({ proof: Proof, ...WORK, result: str() }), DONE),
		block: method(obj({ proof: Proof, ...WORK, why: str() }), DONE),
		ask: method(obj({ proof: Proof, ...ASKED }), obj({ id: int(), n: int() })),
		/** `first`: the first entry of the run that calls it, whose last words are to be the answer. */
		finish: method(obj({ proof: Proof, first: int(), outcome: Outcome }), DONE),
		/** The exact end of the run that called `finish`; `whole`: it said it to the end, and nothing follows. */
		answered: method(obj({ proof: Proof, first: int(), entry: int(), text: str(), whole: bool() }), DONE),
		/** The run that called `finish` is over, and had no end that could be told. */
		unanswered: method(obj({ first: int() }), DONE),
		assign: method(obj({ proof: Proof, ...BATCH }), obj({ works: arr(int()) })),
		/**
		 * What the worker sees of its own tasks. `now`: some task can run; else its run waits (`parked`), for one of `asks` or
		 * for a time; else nothing. `quiet`: that has been so for a while, so nothing is just about to begin.
		 */
		tell: method(
			obj({
				quiet: bool(),
				now: oneOf("running", "parked", "idle"),
				asks: arr(str()),
				stops: int(),
				at: EpochMs,
			}),
		),
		/** Stays out for as long as the worker is there: its end is how the server learns that it went. */
		here: method(),
		/** The tools of its role are on this worker. */
		installed: method(),
	},
});
