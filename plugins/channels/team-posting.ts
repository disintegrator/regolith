// What a message in a team's thread does that says whom it is for: the team, with the answer to its question if it is one,
// or people alone. Effects over a `TeamThread`, which the server makes for one person's call to one channel. A message
// that says nothing of that goes the way of every other one (`posting.ts`).
import type { PersonId, Reference, SessionId } from "@earendil-works/pi-roam/v1";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { denial, fromRoam, refusal, type RoamError } from "../../shared/roam.ts";
import { type KickoffAt } from "./kickoff.ts";
import { mayInTime } from "./access.ts";
import { type Author, type HandleId, HandleMention, type To } from "./contract.ts";
import { messages } from "./messages.ts";
import { ChannelLog, digestOf, type Post, readable, requestOf, say, told } from "./posting.ts";
import { background } from "./reported.ts";
import type { Request } from "./sends.ts";
import { handlesIn, labelled } from "./starting.ts";
import type { ChannelStore, StoredKind, TeamTold } from "./store.ts";
import { type Answers, seatsAtWork, type Team } from "./team-rules.ts";

type Person = Extract<Author, { kind: "person" }>;

export class TeamThread extends Context.Service<
	TeamThread,
	{
		team(root: number): Effect.Effect<Team | null, RoamError>;
		/** Whether `person` may send to `session`'s agent. */
		maySend(session: SessionId, person: PersonId): Effect.Effect<boolean, RoamError>;
		/** Stores the message with its team told of it, or neither, and says why not. */
		tell(message: ToldMessage, goal: number, answers: Answers | null): Effect.Effect<TeamTold, RoamError>;
	}
>()("regolith.channels/TeamThread") {}

type ToldMessage = {
	readonly root: number;
	readonly author: Person;
	readonly kind: Extract<StoredKind, "said" | "pressed">;
	readonly parts: readonly SendPart[];
	readonly request: Request | null;
};

/** `TeamThread` by the store and Pi's roles. */
export const teamThread = ({ channel, host, store }: Pick<KickoffAt, "channel" | "host"> & { store: Store }) =>
	TeamThread.of({
		team: (root) => fromRoam((call) => store.team({ channel, root }, call) as Promise<Team | null>),
		maySend: (session, person) => mayInTime(host, session, person),
		tell: ({ request, parts, ...message }, goal, answers) =>
			fromRoam((call) =>
				store.tellTeam(
					{
						message: {
							...message,
							...(request === null ? {} : { request }),
							channel,
							parts: [...parts],
							audience: "everyone",
							answer: null,
						},
						goal,
						answers,
					},
					call,
				),
			),
	});
type Store = Reference<typeof ChannelStore>;

const onlyPeople = Effect.fail(
	denial("channels: only people write to a team", { message: messages.message("onlyPeopleTeam") }),
);
const noTeam = Effect.fail(refusal("channels: no team in this thread", { message: messages.message("noTeam") }));

/** The team of thread `root`, if `by` may send to every session of it that is where it was: their words may go to each. */
const reachable = Effect.fnUntraced(function* (root: number, by: Person) {
	const thread = yield* TeamThread;
	const team = root === 0 ? null : yield* thread.team(root);
	if (team === null) return yield* noTeam;
	// Over it takes nothing, whoever may send there: that is said as it is stored.
	if (team.team.outcome !== "none") return team;
	const isAway = (seat: string) =>
		team.events.some((each) => each.open && each.seat === seat && each.about.startsWith("seat-"));
	for (const { seat, session } of seatsAtWork(team))
		if (!isAway(seat) && !(yield* thread.maySend(session, by.person)))
			return yield* denial("channels: no Send on a team's session", { message: messages.message("mayNotSendTeam") });
	return team;
});

const hand = Effect.fnUntraced(function* (
	message: ToldMessage,
	goal: number,
	answers: Answers | null,
	isPress: boolean,
) {
	const log = yield* ChannelLog;
	const its = yield* (yield* TeamThread).tell(message, goal, answers);
	if (its.kind === "not")
		return yield* refusal(`channels: the team can't get it: ${its.why}`, { message: whyNot(its, isPress) });
	// Sent before by the same call twice at once: that one tells of it.
	if (its.kind === "told") yield* told(log, its.n, true);
	return its.n;
}, background);

function whyNot({ why, who }: Extract<TeamTold, { kind: "not" }>, isPress: boolean) {
	switch (why) {
		case "answered":
			return isPress ? messages.message("alreadyAnswered", who) : messages.message("answeredMeanwhile", who);
		case "not-ready":
			return messages.message("teamStarting");
		case "over":
			return messages.message("teamFinished");
		case "no-team":
			return messages.message("noTeam");
		default:
			return messages.message("questionClosed");
	}
}

/** Posts what `author` said for whom it says it is. */
export const sayTo = Effect.fnUntraced(function* (author: Author, to: Exclude<To, { kind: "start" }>, post: Post) {
	if (author.kind !== "person") return yield* onlyPeople;
	// Handles are names here: nobody is woken by them.
	if (to.kind === "people") return yield* say(author, { ...post, parts: post.parts.map(asWords) });
	const request = requestOf(post.requestId, digestOf(post));
	const sent = yield* (yield* ChannelLog).sent(author, request);
	if (sent !== null) return sent.n;
	yield* readable(post.parts);
	const team = yield* reachable(post.root, author);
	const members = team.seats.filter(({ retired, handle }) => !retired && handle !== "");
	const parts = post.parts.map((part) => {
		const [handle] = handlesIn([part]);
		const its = members.find((each) => each.handle === handle);
		if (its !== undefined) return labelled([part], { handle: its.handle as HandleId, name: its.handleName })[0]!;
		return part;
	});
	for (const part of parts) {
		const [handle] = handlesIn([part]);
		if (handle !== undefined && !Predicate.isString(part) && !members.some((each) => each.handle === handle))
			return yield* refusal("channels: a handle outside the team", {
				message: messages.message("notInTeam", part.label),
			});
	}
	const answers = post.answers === undefined ? null : { id: post.answers, option: "" };
	const message = { root: post.root, author, kind: "said", parts, request } as const;
	return yield* hand(message, to.goal, answers, false);
});

const asWords = (part: SendPart): SendPart =>
	!Predicate.isString(part) && part.type === HandleMention.name ? `@${part.label}` : part;

/** Presses an option of a team's question for `by`; answers where their message is. */
export const answerQuestion = Effect.fnUntraced(function* (
	by: Author,
	{
		root,
		goal,
		question,
		option,
		requestId,
	}: {
		readonly root: number;
		readonly goal: number;
		readonly question: number;
		readonly option: string;
		readonly requestId?: string | undefined;
	},
) {
	if (by.kind !== "person") return yield* onlyPeople;
	const request = requestOf(requestId, ["answer", root, goal, question, option]);
	const sent = yield* (yield* ChannelLog).sent(by, request);
	if (sent !== null) return sent;
	const team = yield* reachable(root, by);
	// The words are the team's own, as it offered them.
	const label = team.questions.find(({ id }) => id === question)?.options.find(({ id }) => id === option)?.label ?? "";
	const message = { root, author: by, kind: "pressed", parts: [label], request } as const;
	return { root, n: yield* hand(message, goal, { id: question, option }, true) };
});
