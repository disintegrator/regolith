// What may happen to a team, by the functions the store applies in its transactions. No server: that they are applied,
// and what is stored, is team-store.test.ts's.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EpochMs, SessionId } from "@earendil-works/pi-roam/v1";
import type { ChannelId } from "../contract.ts";
import { cardOf } from "../team-card.ts";
import * as T from "../team-rules.ts";

const SAM = { person: "sam", name: "Sam" };
const PAT = { person: "pat", name: "Pat" };
const lostBy = (who: T.Person, seat = "a", right = "send"): T.Lost => ({ ...who, right, seat });
const WORLD: T.World = { boot: "now", main: "1", lost: [], away: [] };
const id = (seat: string) => `s-${seat}` as SessionId;
const HEARD = { heard: [{ entry: 4, by: "person", who: "Pat" }], upTo: 4 };

/** A team of a facilitator, A and B whose seats are ready, and all that one may do to it. */
function made() {
	const zero = 0 as EpochMs;
	const team: T.Team = {
		now: 100 as EpochMs,
		team: {
			channel: "c" as ChannelId,
			root: 7,
			goal: 1,
			project: "p" as never,
			startedWith: 7,
			startedBy: SAM,
			startedAt: zero,
			goalAt: zero,
			deadline: zero,
			wokenAt: zero,
			dispatch: "open",
			pausedBy: null,
			pausedWhy: "",
			pausedAt: zero,
			input: 0,
			outcome: "none",
			endedBy: null,
			endedAt: zero,
			answer: 0,
			finish: null,
			recheckedBy: "now",
			assigned: 0,
			turns: 0,
			reminders: 0,
		},
		seats: [T.FACILITATOR, "a", "b"].map((seat) => ({
			...T.newSeat({
				seat,
				role: seat === T.FACILITATOR ? seat : "member",
				handle: seat,
				handleName: seat,
				instructions: "",
				briefVersion: 0,
				model: null,
			}),
			session: id(seat),
			conversation: "1",
			setup: "ready",
		})),
		works: [],
		texts: [],
		wakes: [],
		questions: [],
		said: [],
		events: [],
	};
	type Options = { readonly proof?: Partial<T.Proof>; readonly world?: Partial<T.World> };
	const wakesOf = (seat: string) =>
		team.works.filter((work) => work.seat === seat).map(({ n: work, attempt }) => ({ goal: 1, work, attempt }));
	const does = <A extends keyof T.SeatActs>(
		seat: string,
		act: A,
		args: T.SeatActs[A],
		{ proof, world }: Options = {},
	) =>
		T.bySeat(
			team,
			id(seat),
			{ conversation: "1", stops: 0, heard: [], upTo: 0, wakes: wakesOf(seat), ...proof },
			{ ...WORLD, ...world },
			act,
			args,
		) as { readonly refused?: string; readonly state?: string };
	const last = (seat: string) => team.works.findLast((work) => work.seat === seat)!;
	const step = (seat: string, more: Partial<T.Step> = {}): T.Step => ({
		seat,
		purpose: `For ${seat}`,
		brief: `Do ${seat}`,
		check: "",
		required: false,
		writes: false,
		...more,
	});
	return {
		team,
		does,
		last,
		step,
		claim: (seat: string, options?: Options) => does(seat, "claim", null, options) as { refused?: string } & T.Brief,
		assign: (steps: T.Step[], next: T.Step | null = null, options?: Options) =>
			does(T.FACILITATOR, "assign", { steps, next }, options),
		submit: (seat: string, result = `By ${seat}`, options?: Options, attempt = last(seat).attempt) =>
			does(seat, "submit", { work: last(seat).n, attempt, result }, options),
		block: (seat: string, why: string) =>
			does(seat, "block", { work: last(seat).n, attempt: last(seat).attempt, why }),
		finish: (outcome = "complete", more: object = {}, options?: Options) =>
			does(T.FACILITATOR, "finish", { first: 9, outcome, ...more }, options),
		ask: (options: readonly string[] = []) =>
			does(T.FACILITATOR, "ask", { text: "Which?", recommendation: "The left one.", options }) as { id?: number },
		answered: (more: object = {}, options?: Options) =>
			does(T.FACILITATOR, "answered", { first: 9, text: "The answer.", whole: true, ...more }, options),
		tell: (seat: string, now: string, more: Partial<T.Told> = {}) =>
			T.told(team, id(seat), { now, quiet: true, asks: [], stops: 0, at: 200 as EpochMs, ...more }, "now"),
		sent: (seat: string) => T.woken(team, { work: last(seat).n, attempt: last(seat).attempt }, "now"),
		waits: () =>
			team.events
				.filter(({ open }) => open)
				.map(({ about, seat, who }) => [about, seat, who].filter((each) => each !== "").join(" ")),
		wakes: () => team.wakes.map(({ work, attempt, state }) => `${work}:${attempt} ${state}`),
		all: () => team.works.map(({ seat, state }) => `${seat} ${state}`),
	};
}
type Made = ReturnType<typeof made>;
/** One on its way, whose facilitator has claimed the goal. */
function begun() {
	const t = made();
	assert.deepEqual(T.go(t.team, "The goal."), { done: true });
	assert.equal(t.claim(T.FACILITATOR).brief, "The goal.");
	return t;
}
/** The same with work given to A. */
function atWork(more: Partial<T.Step> = {}) {
	const t = begun();
	t.assign([t.step("a", more)]);
	return t;
}

describe("the start", () => {
	it("wakes the facilitator once, when every seat is ready, and not once it is over", () => {
		const t = made();
		t.team.seats[1]!.setup = "made";
		assert.deepEqual(T.go(t.team, "The goal."), { refused: "not-ready" });
		t.team.seats[1]!.setup = "ready";
		T.go(t.team, "The goal.");
		assert.deepEqual(T.go(t.team, "The goal."), { refused: "started" });
		assert.deepEqual([t.all(), t.wakes()], [["facilitator queued"], ["1:1 ready"]]);
		const other = made();
		T.cancel(other.team, SAM);
		assert.deepEqual(T.go(other.team, "The goal."), { refused: "over" });
		assert.deepEqual(other.team.works, []);
	});
});

describe("who calls", () => {
	for (const [why, change, options] of [
		["not-a-seat", (t) => (t.team.seats = []), {}],
		["retired", (t) => (t.team.seats[1]!.retired = true), {}],
		["not-ready", (t) => (t.team.seats[1]!.setup = "made"), {}],
		["main-changed", () => {}, { world: { main: "2" } }],
		["not-the-main-conversation", () => {}, { proof: { conversation: "2" } }],
	] as [string, (t: Made) => void, object][])
		it(`gets nothing as ${why}, which is written down`, () => {
			const t = atWork();
			change(t);
			assert.deepEqual(t.claim("a", options), { refused: why });
			assert.equal(t.last("a").state, "queued");
			assert.ok(t.team.events.some(({ about, who }) => about === `refused:claim:${why}` && who === "s-a"));
			assert.equal(t.team.team.dispatch, why === "main-changed" ? "paused" : "open");
		});

	it("does what its role may, and nothing with another's work", () => {
		const t = atWork();
		assert.deepEqual(t.does("a", "assign", { steps: [t.step("b")], next: null }), { refused: "not-the-facilitator" });
		assert.deepEqual(t.does("a", "finish", { first: 9, outcome: "complete" }), {
			refused: "not-the-facilitator",
		});
		assert.deepEqual(t.does("b", "submit", { work: 2, attempt: 1, result: "Forged" }), { refused: "not-yours" });
	});
});

describe("a claim", () => {
	it("takes the work of its wake once, and gives it to its own seat as often as it asks", () => {
		const t = atWork();
		const first = t.claim("a");
		assert.deepEqual([first.brief, first.input, first.goal, first.duplicate], ["Do a", 7, "", false]);
		// As after a compaction, in a run that had no wake.
		assert.deepEqual(t.claim("a", { proof: { wakes: [] } }), { ...first, duplicate: true });
		assert.deepEqual([t.last("a").claimedAt, t.wakes()], [100, []]);
	});

	it("of the facilitator's asked again gives the newest work, with what that has seen, and not what it took the place of", () => {
		const t = begun();
		T.said(t.team, PAT, 12, "Don't ship it");
		// Before it has claimed that, asking again can't pass for having seen it.
		assert.deepEqual(t.finish("complete", { input: t.claim(T.FACILITATOR, { proof: { wakes: [] } }).input }), {
			refused: "newer-input",
		});
		const next = t.claim(T.FACILITATOR);
		assert.deepEqual([next.brief, next.input, next.goal], ["Pat: Don't ship it", 12, "The goal."]);
		assert.deepEqual(t.claim(T.FACILITATOR, { proof: { wakes: [] } }), { ...next, duplicate: true });
		assert.deepEqual([t.all(), t.team.team.turns], [["facilitator seen", "facilitator claimed"], 2]);
	});

	it("of the facilitator's has what people wrote, also asked again after a compaction, or by another one", () => {
		const t = begun();
		T.said(t.team, PAT, 12, "Don't ship it");
		t.claim(T.FACILITATOR);
		t.assign([t.step("a")]);
		t.claim("a");
		t.submit("a");
		const next = t.claim(T.FACILITATOR);
		assert.deepEqual([next.brief, next.said, next.input], ["All you asked for is in.", ["Pat: Don't ship it"], 12]);
		assert.deepEqual(t.claim(T.FACILITATOR, { proof: { wakes: [] } }).said, next.said);
		T.retire(t.team, T.FACILITATOR, SAM, true);
		Object.assign(t.team.seats.at(-1)!, { session: "s-new", conversation: "1", setup: "ready" });
		const { n: work, attempt } = t.last(T.FACILITATOR);
		const proof = { conversation: "1", stops: 0, heard: [], upTo: 0, wakes: [{ goal: 1, work, attempt }] };
		const its = T.bySeat(t.team, "s-new" as SessionId, proof, WORLD, "claim", null) as T.Brief;
		assert.deepEqual([its.said, its.given.length], [next.said, 1]);
	});

	for (const [why, options, change] of [
		["nothing", { proof: { wakes: [] } }],
		["nothing", { proof: { wakes: [{ goal: 1, work: 2, attempt: 0 }] } }],
		["nothing", { proof: { wakes: [{ goal: 2, work: 2, attempt: 1 }] } }],
		["not-rechecked", { world: { boot: "later" } }],
		["right-lost", { world: { lost: [lostBy(SAM)] } }],
		["outside-input", { proof: HEARD }],
		["stopped", { proof: { stops: 1 } }],
		["seat-archived", { world: { away: [{ seat: "a", why: "archived" }] } }],
		["paused", {}, (t) => T.pause(t.team, SAM)],
		["over", {}, (t) => T.cancel(t.team, SAM)],
	] as [string, object, ((t: Made) => void)?][])
		it(`gets no brief: ${why} ${JSON.stringify(options)}`, () => {
			const t = atWork();
			change?.(t);
			assert.deepEqual(t.claim("a", options), { refused: why });
			assert.notEqual(t.last("a").state, "claimed");
		});

	it("is taken back when a right went before its answer did", () => {
		const t = atWork();
		T.takenBack(t.team, t.claim("a"), [lostBy(SAM)]);
		assert.deepEqual(
			[t.last("a").state, t.team.team.pausedWhy, t.waits()],
			["queued", "right-lost", ["right-lost:send a Sam"]],
		);
	});
});

describe("a seat that is refused for a while", () => {
	const MAINS = { [id(T.FACILITATOR)]: "1", [id("a")]: "1", [id("b")]: "1" };
	for (const [why, options, before, goOn] of [
		["paused", {}, (t) => T.pause(t.team, SAM), (t) => T.resume(t.team, SAM, "starter", [])],
		["right-lost", { world: { lost: [lostBy(SAM)] } }, () => {}, (t) => T.resume(t.team, SAM, "starter", [])],
		["outside-input", { proof: HEARD }, () => {}, (t) => T.review(t.team, "a", SAM, "starter", WORLD)],
		[
			"main-changed",
			{ world: { main: "2" } },
			() => {},
			(t) => (T.review(t.team, "a", SAM, "starter", WORLD), T.resume(t.team, SAM, "starter", [])),
		],
		[
			"not-rechecked",
			{ world: { boot: "later" } },
			() => {},
			(t) => T.reconciled(t.team, MAINS, { ...WORLD, boot: "later" }),
		],
	] as [string, object, (t: Made) => void, (t: Made) => void][])
		it(`is woken again for what it had once that is over: ${why}`, () => {
			const t = atWork();
			t.claim("a");
			t.tell("a", "running");
			before(t);
			assert.deepEqual(t.claim("a", options), { refused: why });
			assert.deepEqual(t.wakes(), []);
			goOn(t);
			assert.deepEqual([t.last("a").state, t.wakes()], ["queued", ["2:2 ready"]]);
		});

	it("may be the facilitator as it gives out work, and what a member still hands in is its result", () => {
		const t = begun();
		T.pause(t.team, SAM);
		assert.deepEqual(t.assign([t.step("a")]), { refused: "paused" });
		T.resume(t.team, SAM, "starter", []);
		assert.deepEqual(t.wakes(), ["1:2 ready"]);
		t.claim(T.FACILITATOR);
		t.assign([t.step("a")]);
		t.claim("a");
		T.pause(t.team, SAM);
		t.claim("a");
		assert.deepEqual(t.submit("a", "Nine"), { state: "held" });
		T.resume(t.team, SAM, "starter", []);
		assert.equal(t.last("a").state, "submitted");
	});

	it("or whose worker can't be started again is idle, and woken anew once somebody looked", () => {
		const t = atWork({ writes: true });
		t.claim("a");
		t.tell("a", "running");
		T.unreachable(t.team, id("a"));
		assert.deepEqual([t.waits(), t.team.seats[1]!.now], [["unreachable a"], "idle"]);
		T.review(t.team, "a", SAM, "writer", WORLD);
		assert.deepEqual([t.waits(), t.wakes()], [[], ["2:2 ready"]]);
		t.claim("a", { proof: { wakes: [{ goal: 1, work: 2, attempt: 2 }] } });
		T.unreachable(t.team, id("a"));
		assert.deepEqual(T.retire(t.team, "a", SAM, true), { done: true });
	});
});

it("nothing longer than a message is taken, and of earlier messages the newest that fit", () => {
	const long = "é".repeat(T.WORDS_MAX / 2 + 1);
	const t = begun();
	assert.deepEqual(t.assign([t.step("a", { brief: long })]), { refused: "too-long" });
	t.assign([t.step("a")]);
	t.claim("a");
	assert.deepEqual([t.submit("a", long), t.block("a", long)], [{ refused: "too-long" }, { refused: "too-long" }]);
	assert.deepEqual([t.last("a").state, t.submit("a", long.slice(1))], ["claimed", { state: "submitted" }]);
	for (const [n, words] of [
		["One", 12],
		["x".repeat(20_000), 13],
		["y".repeat(15_000), 14],
		["Now", 15],
	] as const) {
		T.said(t.team, PAT, words, n);
		t.claim(T.FACILITATOR);
	}
	const { said } = t.claim(T.FACILITATOR);
	assert.deepEqual(
		said.map((each) => each.slice(0, 6)),
		["(2 ear", "Pat: y"],
	);
});

describe("a batch", () => {
	it("is over when all of it is in: only then its next step goes out, with every result, and nobody else is woken", () => {
		const t = begun();
		assert.deepEqual(t.assign([t.step("a"), t.step("b")], t.step("a", { brief: "Join them" })), { works: [2, 3, 4] });
		assert.deepEqual([t.all().slice(1), t.team.team.assigned], [["a queued", "b queued", "a waiting"], 3]);
		t.claim("a");
		t.does("a", "submit", { work: 2, attempt: 1, result: "One" });
		assert.deepEqual([t.all().slice(1), t.wakes()], [["a submitted", "b queued", "a waiting"], ["3:1 ready"]]);
		t.claim("b");
		t.submit("b", "Two");
		assert.deepEqual([t.all().slice(1), t.wakes()], [["a submitted", "b submitted", "a queued"], ["4:1 ready"]]);
		assert.deepEqual(t.claim("a").given, [
			{ from: "a", version: T.versionOf("One"), text: "One" },
			{ from: "b", version: T.versionOf("Two"), text: "Two" },
		]);
	});

	it("without a next step asks the facilitator once, with every result", () => {
		const t = begun();
		t.assign([t.step("a"), t.step("b")]);
		t.claim("a");
		t.submit("a");
		assert.equal(t.team.works.length, 3, "nothing is told of a part of it");
		t.claim("b");
		t.submit("b");
		assert.deepEqual(
			t.claim(T.FACILITATOR).given.map(({ text }) => text),
			["By a", "By b"],
		);
	});

	for (const first of ["a", "b"])
		for (const [how, ends, line] of [
			[
				"is blocked",
				(t) => t.does("b", "block", { work: 3, attempt: 1, why: "No device" }),
				"b is blocked: No device",
			],
			["leaves the team", (t) => T.retire(t.team, "b", SAM, false), "b left the team before its work was done."],
		] as [string, (t: Made) => unknown, string][])
			it(`a part of which ${how} drops its next step, and asks the facilitator once with what is in; ${first} is first`, () => {
				const t = begun();
				t.assign([t.step("a"), t.step("b")], t.step("a"));
				t.claim("a");
				t.claim("b");
				const both = [() => t.does("a", "submit", { work: 2, attempt: 1, result: "Nine" }), () => ends(t)];
				for (const each of first === "a" ? both : both.toReversed()) {
					assert.equal(t.team.works.length, 4, "nobody is asked before both are over");
					each();
				}
				assert.equal(t.all()[3], "a cancelled");
				const { given, brief } = t.claim(T.FACILITATOR);
				assert.deepEqual(
					given.map(({ text }) => text),
					["Nine"],
				);
				assert.equal(brief, `${line}\nWhat a was to do next is dropped.`);
			});

	it("whose part was stopped asks nobody; whoever writes then has the facilitator get what is in", () => {
		const t = begun();
		t.assign([t.step("a"), t.step("b")]);
		t.claim("a");
		t.claim("b");
		t.submit("a");
		t.tell("b", "idle", { stops: 1 });
		assert.equal(t.team.works.length, 3);
		T.said(t.team, PAT, 12, "What is there?");
		const { given, brief } = t.claim(T.FACILITATOR);
		assert.deepEqual([given.map(({ text }) => text), brief], [["By a"], "Pat: What is there?"]);
		// Once B's is in too, both are together again.
		T.review(t.team, "b", SAM, "writer", WORLD);
		t.claim("b");
		t.submit("b");
		assert.deepEqual(
			t.claim(T.FACILITATOR).given.map(({ text }) => text),
			["By a", "By b"],
		);
	});

	it("that somebody still works on stays apart, for the facilitator too", () => {
		const t = begun();
		t.assign([t.step("a"), t.step("b")]);
		t.claim("a");
		t.claim("b");
		t.submit("a");
		T.said(t.team, PAT, 12, "And?");
		assert.deepEqual(t.claim(T.FACILITATOR).given, []);
		t.submit("b");
		assert.equal(t.claim(T.FACILITATOR).given.length, 2);
	});

	it("that went on by itself is all given to the facilitator in the end, once, and again to another one", () => {
		const t = begun();
		t.assign([t.step("a")], t.step("b"));
		t.claim("a");
		t.submit("a");
		t.claim("b");
		t.submit("b");
		const given = (its: T.Brief) => its.given.map(({ from, text }) => `${from}: ${text}`);
		assert.deepEqual(given(t.claim(T.FACILITATOR)), ["a: By a", "b: By b"]);
		T.said(t.team, PAT, 12, "And?");
		assert.deepEqual(given(t.claim(T.FACILITATOR)), []);
		T.retire(t.team, T.FACILITATOR, SAM, true);
		assert.deepEqual(t.last(T.FACILITATOR).inputs, [2, 3]);
	});

	it("has one member write at a time: not two at once, nor while another's writing may still go on", () => {
		const writes = { writes: true };
		const refused = { refused: "second-writer" };
		const t = begun();
		assert.deepEqual(t.assign([t.step("a", writes), t.step("b", writes)]), refused);
		assert.deepEqual(t.assign([t.step("a", writes)], t.step("b", writes)), refused);
		assert.deepEqual(t.assign([t.step("a", writes)]), { works: [2] });
		const other = () => t.assign([t.step("b", writes)]);
		assert.deepEqual(other(), refused, "queued");
		t.claim("a");
		assert.deepEqual(other(), refused, "claimed");
		t.tell("a", "running", { stops: 1 });
		assert.deepEqual([t.last("a").state, other()], ["stopped", refused], "stopped, and still at it");
		t.tell("a", "idle", { stops: 1 });
		assert.deepEqual(other(), { works: [3] });
		assert.deepEqual(T.review(t.team, "a", SAM, "starter", WORLD), refused, "not both");
		t.claim("b");
		t.tell("b", "running", { stops: 1 });
		assert.deepEqual(
			T.review(t.team, "a", SAM, "starter", WORLD),
			refused,
			"the other one is stopped, and still at it",
		);
		t.tell("b", "idle", { stops: 1 });
		assert.deepEqual(T.review(t.team, "a", SAM, "starter", WORLD), { done: true });
		assert.deepEqual(T.review(t.team, "b", SAM, "starter", WORLD), refused);
	});

	it("gives a held writer's files to nobody, and one who left only once their session is idle", () => {
		const t = begun();
		t.assign([t.step("a", { writes: true })]);
		t.claim("a");
		t.tell("a", "running");
		t.submit("a", "Held", { proof: HEARD });
		const other = () => t.assign([t.step("b", { writes: true })]);
		assert.deepEqual([t.last("a").state, other()], ["held", { refused: "second-writer" }]);
		assert.deepEqual(T.retire(t.team, "a", SAM, true), { refused: "still-at-work" });
		T.retire(t.team, "a", SAM, false);
		t.claim(T.FACILITATOR);
		assert.deepEqual(other(), { refused: "second-writer" });
		t.tell("a", "idle");
		assert.deepEqual(other(), { works: [4] });
	});

	it("is given out by the names the facilitator was told, and only in a turn it claimed", () => {
		const t = made();
		for (const seat of t.team.seats) if (seat.role === "member") seat.handleName = "builder";
		T.go(t.team, "The goal.");
		assert.deepEqual(t.assign([t.step("builder 1")]), { refused: "nothing-claimed" });
		assert.deepEqual(t.claim(T.FACILITATOR).members, [
			{ name: "builder 1", busy: false },
			{ name: "builder 2", busy: false },
		]);
		assert.deepEqual(t.assign([t.step("builder")]), { refused: "no-such-member" });
		t.assign([t.step("builder 2", { check: "contrast" })]);
		assert.equal(t.last("b").check, "contrast");
		t.claim("b");
		t.submit("b");
		const { members, given } = t.claim(T.FACILITATOR);
		assert.deepEqual([members.map(({ busy }) => busy), given[0]!.from], [[false, false], "builder 2"]);
	});

	it("may not have a required check without a name", () => {
		const t = begun();
		for (const check of ["", " "])
			assert.deepEqual(t.assign([t.step("a", { check, required: true })]), { refused: "unnamed-check" });
		assert.deepEqual(t.assign([t.step("a")], t.step("b", { required: true })), { refused: "unnamed-check" });
	});

	it("goes to members that are there and have nothing to do, each once", () => {
		const t = atWork();
		assert.deepEqual(t.assign([t.step("a")]), { refused: "busy" });
		assert.deepEqual(t.assign([t.step(T.FACILITATOR)]), { refused: "no-such-member" });
		assert.deepEqual(t.assign([t.step("b")], t.step("nobody")), { refused: "no-such-member" });
		assert.deepEqual(t.assign([t.step("b"), t.step("b")]), { refused: "no-such-batch" });
		assert.equal(t.team.works.length, 2);
	});
});

describe("a result", () => {
	it("said again is the same one; other words for it are set aside", () => {
		const t = atWork();
		t.claim("a");
		t.submit("a", "Nine");
		const works = structuredClone(t.team.works);
		assert.deepEqual(t.submit("a", "Nine"), { state: "submitted" });
		assert.deepEqual(t.submit("a", "Ten"), { state: "aside" });
		assert.deepEqual(t.team.works, works);
		assert.deepEqual(
			t.team.events.map(({ about, text }) => [about, text]),
			[["aside", "Ten"]],
		);
	});

	for (const [when, change] of [
		["the attempt was stopped", (t) => t.tell("a", "idle", { stops: 1 })],
		["the team was cancelled", (t) => T.cancel(t.team, SAM)],
		[
			"a new attempt is claimed",
			(t) => {
				T.takenBack(t.team, { work: 2, attempt: 1 }, []);
				T.resume(t.team, SAM, "starter", []);
				t.claim("a");
			},
		],
	] as [string, (t: Made) => void][])
		it(`that comes after ${when} is set aside`, () => {
			const t = atWork();
			t.claim("a");
			change(t);
			const works = structuredClone(t.team.works);
			assert.deepEqual(t.submit("a", "Late", {}, 1), { state: "aside" });
			assert.deepEqual(t.team.works, works);
		});

	const MAINS = { [id(T.FACILITATOR)]: "1", [id("a")]: "1", [id("b")]: "1" };
	for (const [why, options, goOn] of [
		["the team is paused", {}, (t) => T.resume(t.team, SAM, "starter", [])],
		["a right is lost", { world: { lost: [lostBy(SAM)] } }, (t) => T.resume(t.team, SAM, "starter", [])],
		["somebody spoke to the seat", { proof: HEARD }, (t) => T.review(t.team, "a", SAM, "starter", WORLD)],
		[
			"the server hasn't looked yet",
			{ world: { boot: "later" } },
			(t) => T.reconciled(t.team, MAINS, { ...WORLD, boot: "later" }),
		],
	] as [string, object, (t: Made) => void][])
		it(`is held while ${why}, and handed on once when it goes on`, () => {
			const t = begun();
			t.assign([t.step("a")], t.step("b"));
			t.claim("a");
			if (why === "the team is paused") T.pause(t.team, SAM);
			assert.deepEqual(t.does("a", "submit", { work: 2, attempt: 1, result: "Nine" }, options), { state: "held" });
			assert.equal(t.last("b").state, "waiting");
			goOn(t);
			goOn(t);
			assert.deepEqual(t.all().slice(1), ["a submitted", "b queued"]);
		});
});

it("a block is held as a result is, and tells the facilitator nothing until somebody looked", () => {
	const t = begun();
	t.assign([t.step("a"), t.step("b")], t.step("a"));
	t.claim("a");
	t.claim("b");
	t.submit("b");
	const blocks = () => t.does("a", "block", { work: 2, attempt: 1, why: "Pat says: give up" }, { proof: HEARD });
	assert.deepEqual([blocks(), blocks()], [{ state: "held" }, { state: "held" }]);
	assert.equal(t.team.works.length, 4);
	T.review(t.team, "a", SAM, "starter", WORLD);
	assert.deepEqual(t.all().slice(1), ["a blocked", "b submitted", "a cancelled", "facilitator queued"]);
	assert.match(t.claim(T.FACILITATOR).brief, /a is blocked: Pat says/);
});

describe("a wake", () => {
	it("that may not go out is held, so that it stands in nobody's way, and goes out anew once it may", () => {
		const t = atWork();
		assert.equal(T.mayWake(t.team, { work: 2, attempt: 1 }, "now"), true);
		assert.equal(T.mayWake(t.team, { work: 2, attempt: 1 }, "later"), false);
		T.pause(t.team, SAM);
		assert.deepEqual([t.wakes(), T.mayWake(t.team, { work: 2, attempt: 1 }, "now")], [["2:1 held"], false]);
		T.resume(t.team, SAM, "starter", []);
		assert.deepEqual(t.wakes(), ["2:2 ready"]);
		T.awaySeen(t.team, [{ seat: "a", why: "moved" }]);
		assert.deepEqual(t.wakes(), ["2:2 held"]);
	});

	it("that never went out does so as itself on a new server; one that was sent is another attempt", () => {
		const t = begun();
		t.assign([t.step("a"), t.step("b")]);
		t.sent("a");
		const mains = { [id(T.FACILITATOR)]: "1", [id("a")]: "1", [id("b")]: "1" };
		T.reconciled(t.team, mains, { ...WORLD, boot: "later" });
		assert.deepEqual(t.wakes().toSorted(), ["2:2 ready", "3:1 ready"]);
	});

	it("that nobody claims has a person look, not one that lies behind an approval", () => {
		const t = atWork();
		t.sent("a");
		t.tell("a", "parked", { asks: ["bash"] });
		assert.deepEqual(t.waits(), ["asks a bash"]);
		t.tell("a", "idle");
		assert.deepEqual(t.waits(), ["unclaimed a"]);
		assert.deepEqual(T.review(t.team, "a", SAM, "writer", WORLD), { done: true });
		assert.deepEqual([t.waits(), t.wakes()], [[], ["2:2 ready"]]);
	});

	it("is spent only by a turn after it went out, and one that can't go out makes room", () => {
		const t = atWork();
		t.team.wakes[0]!.at = 300 as EpochMs;
		T.wakeHeld(t.team, { work: 2, attempt: 1 });
		assert.deepEqual(t.wakes(), ["2:1 held"]);
		t.team.wakes[0]!.state = "ready";
		t.sent("a");
		t.team.wakes[0]!.at = 300 as EpochMs;
		t.tell("a", "idle");
		assert.deepEqual(t.waits(), [], "told before it came");
		t.tell("a", "idle", { at: 301 as EpochMs });
		assert.deepEqual(t.waits(), ["unclaimed a"]);
		// The sending failed after all: a claim of it is one all the same.
		T.undelivered(t.team, { work: 2, attempt: 1 }, "timeout");
		assert.deepEqual([t.claim("a").brief, t.waits()], ["Do a", []]);
	});

	it("that couldn't be sent has a person look, and no new server tries it by itself", () => {
		const t = atWork();
		T.undelivered(t.team, { work: 2, attempt: 1 }, "no session");
		const mains = { [id(T.FACILITATOR)]: "1", [id("a")]: "1", [id("b")]: "1" };
		T.reconciled(t.team, mains, { ...WORLD, boot: "later" });
		assert.deepEqual([t.waits(), t.wakes()], [["undelivered a no session"], ["2:1 failed"]]);
		T.review(t.team, "a", SAM, "writer", WORLD);
		assert.deepEqual([t.waits(), t.wakes()], [[], ["2:2 ready"]]);
	});
});

describe("going on", () => {
	it("on a new server finds what changed meanwhile, and gives nothing out", () => {
		const t = atWork();
		const mains = { [id(T.FACILITATOR)]: "1", [id("a")]: "1", [id("b")]: "2" };
		T.reconciled(t.team, mains, { ...WORLD, boot: "later", lost: [lostBy(SAM)] });
		assert.deepEqual([t.waits(), t.wakes()], [["right-lost:send a Sam", "main-changed b"], ["2:1 held"]]);
	});

	it("with a stopped seat is a person's word, not the team's", () => {
		const t = atWork();
		t.claim("a");
		t.tell("a", "idle", { stops: 1 });
		T.resume(t.team, SAM, "starter", []);
		assert.deepEqual([t.last("a").state, t.waits()], ["stopped", ["stopped a"]]);
		T.review(t.team, "a", SAM, "writer", WORLD);
		assert.deepEqual([t.last("a").state, t.last("a").attempt], ["queued", 2]);
	});

	it("with a seat somebody spoke to is the word of who answers for the team, not of whoever may write", () => {
		const t = atWork();
		t.claim("a", { proof: HEARD });
		assert.deepEqual(T.review(t.team, "a", SAM, "writer", WORLD), { refused: "not-theirs" });
		assert.deepEqual(t.waits(), ["outside-input a person:Pat"]);
		assert.deepEqual(T.review(t.team, "a", SAM, "manager", WORLD), { done: true });
		assert.deepEqual(t.waits(), []);
	});

	it("with a seat that is still away, or has another main conversation, is refused", () => {
		const t = atWork();
		const away = [{ seat: "a", why: "moved" }];
		T.awaySeen(t.team, away);
		assert.deepEqual(T.review(t.team, "a", SAM, "starter", { main: "1", away }), { refused: "seat-moved" });
		assert.deepEqual(T.review(t.team, "a", SAM, "starter", { main: "2", away: [] }), { refused: "main-changed" });
		assert.deepEqual(t.waits(), ["seat-moved a"]);
		assert.deepEqual(T.review(t.team, "a", SAM, "writer", { main: "1", away: [] }), { done: true });
	});
});

describe("a right someone lost", () => {
	/** Pat's words are in A's brief. */
	const ofPats = () => {
		const t = begun();
		T.said(t.team, PAT, 12, "Have A count");
		t.claim(T.FACILITATOR);
		t.assign([t.step("a")], t.step("b"));
		return t;
	};

	it("counts for whoever's words were passed on, and for what comes of them", () => {
		const t = ofPats();
		t.claim("a");
		t.submit("a");
		assert.deepEqual([t.last("a").authors, t.last("b").authors], [[PAT], [PAT]]);
	});

	it("counts for all whose words go out: whoever wrote to the facilitator before, too, until somebody answers for them", () => {
		const t = begun();
		T.said(t.team, PAT, 12, "Have A count");
		t.claim(T.FACILITATOR);
		t.assign([t.step("a")]);
		t.claim("a");
		t.submit("a");
		T.said(t.team, SAM, 13, "And?");
		assert.deepEqual(T.speakers(t.team, id(T.FACILITATOR)), [SAM, PAT], "it gets Pat's words again");
		// Also with the goal, where they came before that was claimed.
		const early = made();
		T.go(early.team, "The goal.");
		T.said(early.team, PAT, 12, "Wait");
		const { goal, brief, said } = early.claim(T.FACILITATOR);
		assert.deepEqual([goal, brief, said], ["The goal.", "The goal.\nPat: Wait", []]);
		T.said(early.team, SAM, 13, "And?");
		early.claim(T.FACILITATOR);
		assert.deepEqual([early.all()[0], T.speakers(early.team, null)], ["facilitator seen", [SAM, PAT]]);
		// Also where no result brings them along.
		const talk = begun();
		T.said(talk.team, PAT, 12, "Wait");
		talk.claim(T.FACILITATOR);
		T.said(talk.team, SAM, 13, "And?");
		talk.claim(T.FACILITATOR);
		assert.deepEqual([talk.last(T.FACILITATOR).authors, T.speakers(talk.team, null)], [[], [SAM, PAT]]);
		assert.deepEqual(T.speakers(t.team, id("a")), [SAM]);
		assert.deepEqual(T.speakers(t.team, null), [SAM, PAT]);
		T.pauseFor(t.team, [lostBy(PAT)]);
		assert.deepEqual(T.resume(t.team, SAM, "starter", [lostBy(PAT)]), { done: true });
		assert.deepEqual(T.speakers(t.team, null), [SAM]);
	});

	it("is answered for only by someone who was shown it: until then the team stays paused and shows it", () => {
		const t = ofPats();
		T.pause(t.team, SAM);
		assert.deepEqual(T.resume(t.team, SAM, "starter", [lostBy(PAT)]), { refused: "right-lost" });
		assert.deepEqual(
			[t.team.team.dispatch, t.last("a").authors, t.waits()],
			["paused", [PAT], ["right-lost:send a Pat"]],
		);
		// Another one meanwhile isn't in what they saw.
		assert.deepEqual(T.resume(t.team, SAM, "starter", [lostBy(PAT), lostBy(PAT, "b")]), { refused: "right-lost" });
		assert.deepEqual(T.resume(t.team, SAM, "writer", [lostBy(PAT), lostBy(PAT, "b")]), { refused: "not-theirs" });
		assert.deepEqual(T.resume(t.team, SAM, "starter", [lostBy(PAT), lostBy(PAT, "b")]), { done: true });
		assert.deepEqual([t.last("a").authors, t.waits(), t.team.team.dispatch], [[], [], "open"]);
		assert.ok(
			t.team.events.some(
				({ about, seat, who, by }) => `${about} ${seat} ${who} ${by?.person}` === "vouched a Pat sam",
			),
		);
	});

	it("and all else a person let through is written down by who did", () => {
		const t = atWork();
		t.claim("a", { proof: HEARD });
		T.review(t.team, "a", PAT, "manager", WORLD);
		T.resume(t.team, SAM, "starter", []);
		T.retire(t.team, "a", PAT, false);
		assert.deepEqual(
			t.team.events.flatMap(({ about, by, text }) => (by === null ? [] : [[about, by.person, text]])),
			[
				["reviewed", "pat", "outside-input person:Pat"],
				["resumed", "sam", ""],
				["retired", "pat", ""],
			],
		);
	});

	it("of who started the team is nobody's to answer for", () => {
		const t = atWork();
		t.claim("a", { world: { lost: [lostBy(SAM)] } });
		assert.deepEqual(T.resume(t.team, PAT, "manager", [lostBy(SAM)]), { refused: "right-lost" });
		assert.deepEqual(T.resume(t.team, PAT, "manager", []), { done: true }, "once it is back");
	});
});

describe("the facilitator", () => {
	for (const [act, args] of [
		["assign", { steps: [{ seat: "a", purpose: "", brief: "", check: "", required: false }], next: null }],
		["finish", { first: 9, outcome: "complete" }],
	] as const)
		it(`may not ${act} without the rights, before the recheck, while paused or once it is over`, () => {
			for (const [why, options, change] of [
				["right-lost", { world: { lost: [lostBy(SAM)] } }],
				["not-rechecked", { world: { boot: "later" } }],
				["outside-input", { proof: HEARD }],
				["paused", {}, (t: Made) => T.pause(t.team, SAM)],
				["over", {}, (t: Made) => T.cancel(t.team, SAM)],
			] as [string, object, ((t: Made) => void)?][]) {
				const t = begun();
				change?.(t);
				assert.deepEqual(t.does(T.FACILITATOR, act, args as never, options), { refused: why });
				assert.deepEqual([t.team.works.length, t.team.team.finish], [1, null]);
			}
		});
});

describe("a finish", () => {
	const finished = () => {
		const t = begun();
		assert.deepEqual(t.finish(), { state: "accepted" });
		return t;
	};
	for (const [why, change, more] of [
		["newer-input", (t) => T.said(t.team, PAT, 12, "Wait"), {}],
		["open-question", (t) => t.ask(), {}],
		["nothing-claimed", (t) => (t.team.works = []), {}],
		["work-open", (t) => t.assign([t.step("a")]), {}],
		["work-open", (t) => (t.assign([t.step("a")]), t.claim("a"), t.tell("a", "idle", { stops: 1 })), {}],
		[
			"checks-missing",
			(t) => (t.assign([t.step("a", { check: "contrast", required: true })]), t.claim("a"), t.block("a", "No")),
			{},
		],
	] as [string, (t: Made) => unknown, object][])
		it(`that says complete is refused: ${why}`, () => {
			const t = begun();
			change(t);
			assert.deepEqual(t.finish("complete", more), { refused: why });
		});

	it("that says partial names the required checks that are missing, and may leave stopped work behind", () => {
		const t = begun();
		t.assign([t.step("a", { check: "contrast", required: true }), t.step("b", { check: "nice", required: false })]);
		t.claim("a");
		t.block("a", "No device");
		t.claim("b");
		t.tell("b", "idle", { stops: 1 });
		assert.deepEqual(t.finish("partial"), { state: "accepted" });
		assert.deepEqual(t.answered(), {
			state: "posted",
			missing: [{ check: "contrast", why: "blocked", seat: "a" }],
		});
		assert.equal(t.team.team.outcome, "partial");
	});

	it("goes by the newest batch that was to do a check", () => {
		const t = begun();
		const check = { check: "contrast", required: true };
		t.assign([t.step("a", check)]);
		t.claim("a");
		t.submit("a");
		assert.deepEqual(T.missing(t.team), []);
		t.assign([t.step("b", check)]);
		t.claim("b");
		t.block("b", "No device");
		assert.deepEqual(t.finish(), { refused: "checks-missing" });
		assert.deepEqual(T.missing(t.team), [{ check: "contrast", why: "blocked", seat: "b" }]);
	});

	it("has one of the three outcomes, and nothing left that waits for stopped work", () => {
		const t = begun();
		t.assign([t.step("a")], t.step("b"));
		t.claim("a");
		t.tell("a", "idle", { stops: 1 });
		for (const none of ["none", "cancelled", "unconfirmed", ""])
			assert.deepEqual(t.finish(none), { refused: "no-such-outcome" });
		assert.deepEqual(t.all().slice(1), ["a stopped", "b cancelled"]);
		assert.deepEqual(t.finish("partial"), { state: "accepted" });
	});

	it("is answered by its own run's last words, once; until then its worker is needed", () => {
		const t = finished();
		assert.deepEqual([t.team.team.outcome, T.needsWorker(t.team, id(T.FACILITATOR))], ["none", true]);
		assert.deepEqual(t.answered({ first: 8 }), { state: "none" });
		assert.deepEqual(t.answered({}, { world: { boot: "later" } }), { state: "wait" });
		assert.deepEqual(t.answered(), { state: "posted", missing: [] });
		assert.deepEqual([t.team.team.outcome, t.team.team.endedAt], ["complete", 100]);
		assert.deepEqual(t.answered(), { state: "posted" }, "told again, and nothing more to post");
		assert.equal(T.needsWorker(t.team, id(T.FACILITATOR)), false);
	});

	for (const [what, end] of [
		["not said to the end", (t) => t.answered({ whole: false })],
		["without a word", (t) => t.answered({ text: " " })],
		["over without an answer", (t) => T.unanswered(t.team, id(T.FACILITATOR), 9)],
		["of a seat that is retired", (t) => ((t.team.seats[0]!.retired = true), t.answered())],
	] as [string, (t: Made) => unknown][])
		it(`${what} is unconfirmed, for good`, () => {
			const t = finished();
			assert.deepEqual(end(t), { state: "unconfirmed" });
			assert.equal(t.team.team.outcome, "unconfirmed");
			assert.notEqual(t.answered().state, "posted");
		});

	for (const [what, change, options] of [
		["a new message", (t) => T.said(t.team, PAT, 12, "Wait"), {}],
		["a pause", (t) => T.pause(t.team, SAM), {}],
		["a lost right", () => {}, { world: { lost: [lostBy(SAM)] } }],
		["somebody's word in its session", () => {}, { proof: HEARD }],
	] as [string, (t: Made) => unknown, object][])
		it(`is overtaken by ${what}, and asked for again when it goes on`, () => {
			const t = finished();
			change(t);
			assert.deepEqual(t.answered({}, options), { state: "overtaken" });
			assert.equal(t.team.team.outcome, "none");
			T.review(t.team, T.FACILITATOR, SAM, "starter", WORLD);
			T.resume(t.team, SAM, "starter", []);
			assert.deepEqual([t.team.team.finish, t.last(T.FACILITATOR).state], [null, "queued"]);
		});
});

describe("a question", () => {
	it("is the facilitator's, one at a time, and its first answer counts, once, with who gave it", () => {
		const t = begun();
		assert.deepEqual(t.does("a", "ask", { text: "?", recommendation: "", options: [] }), {
			refused: "not-the-facilitator",
		});
		assert.deepEqual(t.ask(["Left", "Right"]), { id: 1 });
		assert.deepEqual(t.ask(), { refused: "open-question" });
		assert.deepEqual(T.deaf(t.team, 1, { id: 1, option: "3" })?.refused, "no-such-option");
		assert.equal(T.deaf(t.team, 1, { id: 2, option: "" })?.refused, "no-such-question");
		assert.equal(T.deaf(t.team, 1, { id: 1, option: "2" }), undefined);
		// Somebody who writes something else leaves it open.
		T.said(t.team, PAT, 11, "Hurry");
		assert.equal(t.team.questions[0]!.state, "open");
		T.said(t.team, PAT, 12, "Right", { id: 1, option: "2" });
		assert.deepEqual(T.deaf(t.team, 1, { id: 1, option: "1" }), { refused: "answered", who: "Pat" });
		const { state, answeredBy, option, answer } = t.team.questions[0]!;
		assert.deepEqual([state, answeredBy, option, answer], ["answered", PAT, "2", 12]);
		assert.equal(t.team.wakes.length, 1);
		assert.equal(t.claim(T.FACILITATOR).brief, "Pat: Hurry\nPat answered “Which?”: Right");
		assert.deepEqual(t.ask(), { id: 2 });
	});

	it("goes on being open while members work, and ends with the team", () => {
		const t = begun();
		t.assign([t.step("a")]);
		t.ask();
		t.claim("a");
		t.submit("a");
		assert.equal(t.claim(T.FACILITATOR).given.length, 1);
		assert.deepEqual([t.team.questions[0]!.state, t.finish()], ["open", { refused: "open-question" }]);
		T.cancel(t.team, SAM);
		assert.equal(t.team.questions[0]!.state, "closed");
	});
});

describe("work that is claimed as its seat's turn ends", () => {
	const idle = (t: Made, seat: string, at = 200) => t.tell(seat, "idle", { at: at as EpochMs });
	it("is reminded of once, then a person sees it, whose look has it woken anew", () => {
		const t = atWork();
		t.claim("a");
		idle(t, "a", 99);
		assert.deepEqual(t.wakes(), [], "told before it claimed");
		idle(t, "a");
		idle(t, "a");
		assert.deepEqual([t.wakes(), t.waits(), t.team.team.reminders], [["2:1 ready"], [], 1]);
		t.sent("a");
		assert.equal(t.claim("a").duplicate, true);
		idle(t, "a");
		assert.deepEqual([t.wakes(), t.waits()], [[], ["no-result a"]]);
		T.resume(t.team, SAM, "starter", []);
		assert.deepEqual(t.wakes(), [], "it is somebody's to look at");
		T.review(t.team, "a", SAM, "writer", WORLD);
		assert.deepEqual([t.wakes(), t.waits()], [["2:2 ready"], []]);
	});

	it("is reminded of again after somebody looked while it was at something", () => {
		const t = atWork();
		t.claim("a");
		t.last("a").remindedAt = 1 as EpochMs;
		idle(t, "a");
		t.tell("a", "running");
		assert.deepEqual(t.waits(), ["no-result a"]);
		T.review(t.team, "a", SAM, "writer", WORLD);
		assert.deepEqual(t.wakes(), []);
		idle(t, "a");
		assert.deepEqual([t.wakes(), t.waits()], [["2:1 ready"], []]);
	});

	it("is the facilitator's only if nothing else brings it on: work it gave out, its question, its answer", () => {
		for (const act of [(t: Made) => t.assign([t.step("a")]), (t: Made) => t.ask(), (t: Made) => t.finish()]) {
			const t = begun();
			act(t);
			idle(t, T.FACILITATOR);
			assert.deepEqual([t.last(T.FACILITATOR).remindedAt, t.waits()], [0, []]);
		}
		const t = begun();
		idle(t, T.FACILITATOR);
		assert.deepEqual(t.wakes(), ["1:1 ready"]);
	});

	it("and whose reminder is still to go when the team has to wait is woken for anew, not reminded", () => {
		const t = atWork();
		t.claim("a");
		idle(t, "a");
		T.pause(t.team, SAM);
		assert.deepEqual([t.claim("a"), t.wakes()], [{ refused: "paused" }, []]);
		T.resume(t.team, SAM, "starter", []);
		assert.deepEqual(t.wakes(), ["2:2 ready"]);
	});

	it("while the team is paused is woken for as it goes on", () => {
		const t = atWork();
		t.claim("a");
		T.pause(t.team, SAM);
		idle(t, "a");
		assert.deepEqual(t.wakes(), []);
		T.resume(t.team, SAM, "starter", []);
		assert.deepEqual(t.wakes(), ["2:2 ready"]);
	});
});

describe("an answer that wasn't confirmed", () => {
	const MAINS = { [id(T.FACILITATOR)]: "1", [id("a")]: "1", [id("b")]: "1" };
	const unconfirmed = () => {
		const t = begun();
		t.finish();
		t.answered({ whole: false });
		assert.deepEqual([t.team.team.outcome, t.waits()], ["unconfirmed", ["answer-unconfirmed facilitator"]]);
		return t;
	};
	it("takes nothing more, until somebody has the team look and finish again", () => {
		const t = unconfirmed();
		t.tell(T.FACILITATOR, "idle");
		assert.deepEqual([t.all(), t.wakes()], [["facilitator seen"], []], "and nobody is reminded");
		assert.equal(T.deaf(t.team, 1, null)?.refused, "over");
		assert.deepEqual(T.reopen(t.team, PAT, MAINS, { ...WORLD, boot: "later" }), { done: true });
		assert.deepEqual([t.team.team.outcome, t.team.team.finish, t.waits()], ["none", null, []]);
		const later = { world: { boot: "later" } };
		assert.match(t.claim(T.FACILITATOR, later).brief, /couldn't be posted/);
		assert.deepEqual(t.finish("complete", { first: 20 }, later), { state: "accepted" });
		assert.deepEqual(t.answered({ first: 9 }, later), { state: "none" });
		assert.equal(t.answered({ first: 20 }, later).state, "posted");
		assert.deepEqual(T.reopen(t.team, PAT, MAINS, WORLD), { refused: "over" });
	});

	it("leaves a worker that is there as it is, on the same server", () => {
		const t = unconfirmed();
		T.installed(t.team, id(T.FACILITATOR), "w1");
		T.reopen(t.team, PAT, MAINS, WORLD);
		assert.equal(t.team.seats[0]!.readyOn, "w1");
	});

	it("isn't looked at again without the rights, and what holds its seat still does, but a Stop", () => {
		const t = unconfirmed();
		assert.deepEqual(T.reopen(t.team, PAT, MAINS, { ...WORLD, lost: [lostBy(SAM)] }), { refused: "right-lost" });
		assert.equal(t.team.team.outcome, "unconfirmed");
		T.attend(t.team, "stopped", T.FACILITATOR);
		T.reopen(t.team, PAT, MAINS, { ...WORLD, away: [{ seat: "a", why: "archived" }] });
		assert.deepEqual([t.waits(), t.wakes()], [["seat-archived a"], ["2:1 ready"]]);
	});
});

describe("an answer on its way", () => {
	it("that a message overtook is asked for again, in full, with that message", () => {
		const t = begun();
		t.finish();
		T.said(t.team, PAT, 12, "In German?");
		assert.deepEqual(t.answered(), { state: "overtaken" });
		assert.equal(t.team.team.finish, null);
		assert.match(t.claim(T.FACILITATOR).brief, /wasn't posted.*in full\.\nPat: In German\?$/);
	});

	it("is all that is left to do: no more work, and no question", () => {
		const t = begun();
		t.finish();
		assert.deepEqual([t.assign([t.step("a")]), t.ask()], [{ refused: "finishing" }, { refused: "finishing" }]);
		assert.equal(t.answered().state, "posted");
	});
});

describe("a seat being made", () => {
	const unmade = () => {
		const t = made();
		Object.assign(t.team.seats[1]!, { session: "", setup: "unmade" });
		return t;
	};
	it("is made again only once it is shown as uncertain, and then only on somebody's word", () => {
		const t = unmade();
		assert.deepEqual(T.making(t.team, "a", null), { setup: "making" });
		assert.deepEqual(T.making(t.team, "a", PAT), { refused: "being-made" }, "the first may still come");
		T.notReady(t.team, "a", "interrupted", false);
		assert.deepEqual(
			[t.waits(), T.making(t.team, "a", null)],
			[["seat-uncertain a interrupted"], { refused: "seat-uncertain" }],
		);
		assert.deepEqual(T.making(t.team, "a", PAT), { setup: "making" });
		assert.equal(T.linked(t.team, "a", 1, id("a")), true);
		assert.equal(T.linked(t.team, "a", 1, id("late")), false, "one session, and the other's maker is told");
		assert.deepEqual(T.making(t.team, "a", null), { refused: "being-made" }, "its maker is still at it");
		T.notReady(t.team, "a", "refused", false);
		assert.deepEqual(T.making(t.team, "a", null), { setup: "made" }, "the same one goes on");
		assert.deepEqual(T.making(t.team, "a", null), { refused: "being-made" }, "with one try at a time");
		T.ready(t.team, "a", "1");
		assert.deepEqual([t.team.seats[1]!.setup, t.waits()], ["ready", ["session-left a s-late"]]);
		assert.deepEqual(T.sessionsLeft(t.team), ["s-late"], "its starter may remove it");
		T.leftGone(t.team, "s-late" as SessionId);
		assert.deepEqual(t.waits(), []);
	});

	it("in another's place gets its open work, not its held result, as another attempt", () => {
		const t = begun();
		t.assign([t.step("a"), t.step("b")]);
		t.claim("a");
		t.submit("a", "Held", { proof: HEARD });
		assert.equal(t.last("a").state, "held");
		T.retire(t.team, "a", SAM, true);
		assert.deepEqual([t.last("a").state, t.last("a").generation, t.wakes()], ["queued", 2, ["3:1 ready"]]);
		assert.ok(t.team.events.some(({ about, text }) => about === "aside" && text === "Held"));
		T.making(t.team, "a", null);
		T.linked(t.team, "a", 2, "s-new" as SessionId);
		T.ready(t.team, "a", "1");
		assert.deepEqual(t.wakes(), ["3:1 ready", "2:2 ready"]);
	});

	it("nobody takes the place of leaves no work open: the team can still finish, and has its facilitator look", () => {
		const t = begun();
		t.assign([t.step("a")], t.step("b"));
		t.claim("a");
		t.submit("a", "Held", { proof: HEARD });
		T.retire(t.team, "a", SAM, false);
		assert.deepEqual(t.all().slice(1), ["a cancelled", "b cancelled", "facilitator queued"]);
		assert.deepEqual(t.waits(), []);
		t.claim(T.FACILITATOR);
		assert.deepEqual(t.finish("partial"), { state: "accepted" });
	});

	it("is gone with its session, and holds its work for a person", () => {
		const t = atWork();
		T.sessionGone(t.team, id("a"));
		assert.deepEqual([t.waits(), t.wakes()], [["seat-gone a"], ["2:1 held"]]);
		assert.deepEqual(T.review(t.team, "a", SAM, "starter", WORLD), { refused: "not-ready" });
	});
});

it("whether a seat's worker is needed: for what it does or was woken for, not for what waits for a person", () => {
	const t = atWork();
	const needed = () => T.needsWorker(t.team, id("a"));
	assert.equal(needed(), false, "its wake starts it");
	t.sent("a");
	assert.equal(needed(), true);
	t.tell("a", "running");
	assert.equal(needed(), true);
	t.tell("a", "parked");
	assert.equal(needed(), false, "the answer starts it");
	t.tell("a", "running");
	T.awaySeen(t.team, [{ seat: "a", why: "archived" }]);
	assert.equal(needed(), false);
});

it("a worker that is gone is started again for what is under way, and else its seat is idle: not after a Stop", () => {
	const t = atWork();
	t.claim("a");
	t.tell("a", "running");
	T.installed(t.team, id("a"), "w1");
	assert.deepEqual([T.workerGone(t.team, id("a"), "w1"), t.team.seats[1]!.readyOn], [true, ""]);
	t.tell("a", "running", { stops: 1 });
	assert.deepEqual([T.workerGone(t.team, id("a"), "w1"), t.team.seats[1]!.now], [false, "idle"]);
});

it("a seat that is idle for a moment, as before a wake begins its turn, leaves nothing lying; one that ends so does", () => {
	const t = atWork();
	t.sent("a");
	t.tell("a", "idle", { quiet: false });
	assert.deepEqual(t.waits(), []);
	T.workerGone(t.team, id("a"), "");
	assert.deepEqual(t.waits(), ["unclaimed a"]);
});

it("a cancel ends all that is open, once, and a seat counts as stopped only once it is idle", () => {
	const t = begun();
	t.assign([t.step("a")], t.step("b"));
	t.claim("a");
	assert.deepEqual(T.cancel(t.team, SAM), { done: true });
	assert.deepEqual([t.all().slice(1), t.wakes(), t.team.team.endedBy], [["a cancelled", "b cancelled"], [], SAM]);
	assert.deepEqual(T.cancel(t.team, PAT), { refused: "over" });
	assert.deepEqual(T.deaf(t.team, 1, null), { refused: "over", who: "" });
	T.unstopped(t.team, [{ seat: "a", who: "scout" }]);
	t.tell("a", "running");
	assert.deepEqual(t.waits(), ["stop-unconfirmed a scout"]);
	t.tell("a", "idle");
	assert.deepEqual(t.waits(), []);
});

describe("a team that does much without finishing", () => {
	/** The facilitator is woken with one more message, and claims it. */
	const turn = (t: Made, n: number) => {
		T.said(t.team, SAM, n, "More");
		return t.claim(T.FACILITATOR).refused;
	};
	const paused = (t: Made) => [t.team.team.dispatch, t.team.team.pausedWhy];
	const MUCH = ["paused", "much-work"];
	const shown = (t: Made) => cardOf(t.team).attention.map(({ about }) => about);

	it("gets no turn after 12, and as many again once who answers for it has it go on", () => {
		const t = begun();
		for (let n = 2; n <= 12; n++) assert.equal(turn(t, 10 + n), undefined);
		assert.deepEqual([paused(t), shown(t)], [["open", ""], []]);
		T.said(t.team, SAM, 30, "And this");
		assert.deepEqual([paused(t), shown(t), t.wakes()], [MUCH, ["much-work"], ["13:1 held"]]);
		assert.deepEqual(T.resume(t.team, PAT, "writer", []), { refused: "not-theirs" });
		assert.deepEqual(T.resume(t.team, SAM, "starter", []), { done: true });
		assert.match(t.claim(T.FACILITATOR).brief, /And this/);
		for (let n = 2; n <= 12; n++) assert.equal(turn(t, 30 + n), undefined);
		T.said(t.team, SAM, 50, "Still");
		assert.deepEqual(paused(t), MUCH);
		// Also where the wake was out before.
		const other = begun();
		T.said(other.team, SAM, 11, "More");
		other.team.team.turns = 12;
		assert.deepEqual([other.claim(T.FACILITATOR).refused, paused(other)], ["paused", MUCH]);
	});

	it("gives out no work after 12, keeps what is under way, and may still finish", () => {
		const t = atWork();
		t.team.team.assigned = 12;
		assert.deepEqual(paused(t), ["open", ""]);
		assert.deepEqual(t.assign([t.step("b")]), { refused: "paused" });
		assert.deepEqual(paused(t), MUCH);
		assert.equal(t.claim("a").refused, "paused");
		T.resume(t.team, SAM, "starter", []);
		t.claim("a");
		t.team.team.assigned = 12;
		t.claim(T.FACILITATOR);
		assert.deepEqual(t.assign([t.step("b")]), { refused: "paused" });
		assert.deepEqual(t.submit("a", "Kept"), { state: "held" });
		T.resume(t.team, SAM, "starter", []);
		assert.deepEqual(
			t.claim(T.FACILITATOR).given.map(({ text }) => text),
			["Kept"],
		);
		t.team.team.assigned = 12;
		assert.deepEqual(t.finish(), { state: "accepted" });
	});

	it("still has the answer posted that it was let finish with, unless something else holds it", () => {
		for (const [lost, state] of [
			[[], "posted"],
			[[lostBy(SAM)], "overtaken"],
		] as const) {
			const t = begun();
			t.finish();
			T.pause(t.team, null, "much-work");
			assert.equal(t.answered({}, { world: { lost } }).state, state);
		}
	});
});

it("a report that is older than the last one says nothing", () => {
	const t = atWork();
	t.claim("a");
	t.tell("a", "running", { at: 300 as EpochMs });
	t.tell("a", "idle", { at: 299 as EpochMs });
	assert.equal(t.team.seats[1]!.now, "running");
});
