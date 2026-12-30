// What the server looks up of Pi before a team's record may change: who may still do what, and which conversation is a
// session's main one. An Effect over `Sight`, which the server makes of Pi's own objects (`sight`). Each answer is of its
// moment: Pi has no lock over roles and this plugin's store together.
import {
	type CallerKey,
	callerKeyOf,
	type Host,
	type PersonId,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	until,
	withTicks,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess, type Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { fromRoam, type RoamError } from "../../shared/roam.ts";
import { mayInTime } from "./access.ts";
import { ACCESS_MS } from "./pace.ts";
import { type Away, type Lost, type Person, seatsAtWork, speakers, type Team } from "./team-rules.ts";

type Roots = Pick<Host<PiRoamPrincipal>, "root">;
const SERVER = callerKey({ kind: "server" });

export class Sight extends Context.Service<
	Sight,
	{
		/** Whether `person` may send to `session`'s agent. */
		sends(session: SessionId, person: PersonId): Effect.Effect<boolean, RoamError>;
		/** Whether `person` may have `session` ask people. */
		requests(session: SessionId, person: PersonId): Effect.Effect<boolean, RoamError>;
		/** Whether `person` may make sessions in `project`. */
		makes(project: WorkspaceId, person: PersonId): Effect.Effect<boolean, RoamError>;
		/** The session's main conversation; null: there is no telling. */
		main(session: SessionId): Effect.Effect<string | null, RoamError>;
		/** Why `session` isn't right below `project` any more; null: it is. */
		away(session: SessionId, project: WorkspaceId): Effect.Effect<string | null, RoamError>;
	}
>()("regolith.channels/Sight") {}

/** What `person` lacks to have the seat of `session` work: `make`, `send` or `request`; null: nothing. */
export const lacking = Effect.fnUntraced(function* (project: WorkspaceId, session: SessionId, person: PersonId) {
	const sight = yield* Sight;
	if (!(yield* sight.makes(project, person))) return "make";
	if (!(yield* sight.sends(session, person))) return "send";
	return (yield* sight.requests(session, person)) ? null : "request";
});

/** The seats whose session is archived, moved or gone. */
export const awayFrom = Effect.fnUntraced(function* (team: Team) {
	const sight = yield* Sight;
	const away: Away[] = [];
	for (const { session, seat } of seatsAtWork(team)) {
		const why = yield* sight.away(session, team.team.project);
		if (why !== null) away.push({ seat, why });
	}
	return away;
});

/**
 * The rights lacking for `session` to be told what waits for it, or for every seat (null): who started the team needs all
 * of theirs, on each seat that isn't away; whoever else has words in it, Send where they go.
 */
export const lostFor = Effect.fnUntraced(function* (team: Team, session: SessionId | null, away: readonly Away[]) {
	const sight = yield* Sight;
	const { startedBy, project } = team.team;
	const lost: Lost[] = [];
	const lack = ({ person, name }: Person, right: string, seat: string) => lost.push({ person, name, right, seat });
	const theirs = startedBy.person as PersonId;
	if (!(yield* sight.makes(project, theirs))) lack(startedBy, "make", "");
	for (const each of seatsAtWork(team)) {
		if (away.some(({ seat }) => seat === each.seat)) continue;
		if (!(yield* sight.sends(each.session, theirs))) lack(startedBy, "send", each.seat);
		else if (!(yield* sight.requests(each.session, theirs))) lack(startedBy, "request", each.seat);
		if (session !== null && session !== each.session) continue;
		for (const other of speakers(team, each.session))
			if (other.person !== startedBy.person && !(yield* sight.sends(each.session, other.person as PersonId)))
				lack(other, "send", each.seat);
	}
	return lost;
});

const inTime = <A>(look: Effect.Effect<A, RoamError>, none: A) =>
	look.pipe(Effect.timeoutOption(ACCESS_MS), Effect.map(Option.getOrElse(() => none)));

/** `Sight` as Pi says it: an answer that doesn't come in time counts as no. */
export function sight(host: Roots, things: Reference<typeof Things>): Sight["Service"] {
	const answerOf = (workspace: WorkspaceId, who: CallerKey) =>
		fromRoam((call) => things.answerOf({ workspace, thing: workspace, callerKey: who }, call));
	const keyOf = (person: PersonId) => callerKeyOf({ kind: "person", person });
	return Sight.of({
		sends: (session, person) => mayInTime(host, session, person),
		requests: (session, person) =>
			Effect.map(answerOf(session, keyOf(person)), (now) => now?.ticks.includes("request") === true),
		makes: (project, person) =>
			Effect.map(answerOf(project, keyOf(person)), (now) => now?.makes?.includes(SessionWorkspace.name) === true),
		main: (session) =>
			inTime(
				fromRoam((call) =>
					host.root(async (root) => {
						const access = await root.get(SessionAccess, { session, callerKey: SERVER });
						const its = await until(access.answer, (now) => now !== undefined, root);
						if (its == null) return null;
						// The agent's thing is of this kind.
						const at = { workspace: session, thing: its.agentThing as never };
						const agent = withTicks(await root.get(AgentKind.contract, at), "read");
						return agent === undefined ? null : await until(agent.main, (now) => now !== null, root);
					}, call),
				),
				null,
			),
		away: Effect.fnUntraced(function* (session, project) {
			const [known] = yield* fromRoam((call) => things.archivedOf({ workspaces: [session] }, call));
			if (known === undefined) return "gone";
			if (known.archived) return "archived";
			return (yield* answerOf(session, SERVER))?.above?.[0] === project ? null : "moved";
		}),
	});
}
