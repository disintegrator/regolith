// The server's `TeamKickoff`: the store, and Pi Roam's calls made as the person whose call it is, but for what is looked
// up: that is asked as the server.
//
// Pi makes whoever makes something its Admin, for good: of a session, of its agent, and of the instructions they give it. A sponsor who loses their
// place in the project would keep both, so they give them back in the same call.
import {
	callerKeyOf,
	type Ctx,
	type Host,
	NO_THING,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	sessionOf,
	ShareList,
	type ThingId,
	ThingsList,
	until,
	withTicks,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type InstructionsId, InstructionsKind } from "@earendil-works/pi-roam/v1/prompt";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { fromRoam, refusal } from "../../shared/roam.ts";
import { mayInTime } from "./access.ts";
import type { Author } from "./contract.ts";
import { addInstructions, defaultsIn, isOffered, type KickoffAt, sessionBy } from "./kickoff.ts";
import { ACCESS_MS } from "./pace.ts";
import { formOf, livesInGlobal } from "./settings.ts";
import { actOnTeam } from "./store.ts";
import type { TeamKeeper } from "./team-keeper.ts";
import type { Team } from "./team-rules.ts";
import { TeamKickoff } from "./team-starting.ts";

type Roots = Pick<Host<PiRoamPrincipal>, "root">;
type Person = Extract<Author, { kind: "person" }>;

const SERVER = callerKey({ kind: "server" });

const agentOf = (host: Roots, session: SessionId) =>
	fromRoam((call) =>
		host.root(async (root) => {
			const { answer } = await root.get(SessionAccess, { session, callerKey: SERVER });
			return (await until(answer, (now) => now != null, root))!.agentThing as ThingId;
		}, call),
	);

const instructionsOf = (host: Roots, session: SessionId) =>
	fromRoam((call) =>
		host.root(async (root) => {
			const at = { workspace: session, kind: InstructionsKind.name, from: "here" } as const;
			const { list } = await root.get(ThingsList, at);
			return (await until(list, () => true, root)).rows.map(({ thing }) => thing);
		}, call),
	);

/** What is made in a session as it is set up: its agent and its instructions. */
const madeIn = Effect.fnUntraced(function* (host: Roots, session: SessionId) {
	return [yield* agentOf(host, session), ...(yield* instructionsOf(host, session))];
});

/** Whether `person` has a role of their own right at `session`, or on `thing` there. */
const ownRow = (host: Roots, session: SessionId, thing: ThingId, { person }: Pick<Person, "person">) =>
	fromRoam((call) =>
		host.root(async (root) => {
			const { list } = await root.get(ShareList, { workspace: session, thing });
			const { rows } = await until(list, () => true, root);
			return rows.some(({ party, rowHere }) => rowHere && party.kind === "person" && party.person === person);
		}, call),
	);

/** When the session of this id was made: its first 48 bits say so. */
const madeAt = (session: SessionId) => Number.parseInt(session.replaceAll("-", "").slice(0, 12), 16);

export function teamKickoff(
	{ channel, host, things, store, settings }: KickoffAt,
	keeper: Reference<typeof TeamKeeper>,
	ctx: Ctx<PiRoamPrincipal>,
	by: Person,
): TeamKickoff["Service"] {
	const who = callerKeyOf({ kind: "person", person: by.person });
	const ticks = (workspace: WorkspaceId) =>
		fromRoam((call) => things.answerOf({ workspace, thing: workspace, callerKey: who }, call));
	return TeamKickoff.of({
		boot: fromRoam((call) => keeper.boot({}, call)),
		channel: Effect.map(livesInGlobal(things, channel), (isGlobal) => ({
			isGlobal,
			form: formOf(settings(), isGlobal),
		})),
		defaults: (place) => defaultsIn(host, place),
		isOffered: (place, model) => isOffered(host, place, model),
		begin: ({ parts, pressed: _pressed, request, ...message }, beginning) =>
			fromRoam((call) =>
				store.beginTeam(
					{
						message: { ...message, ...(request === null ? {} : { request }), channel, parts: [...parts] },
						beginning,
					},
					call,
				),
			).pipe(
				Effect.map((begun) =>
					begun.kind === "begun" ? begun.n : begun.kind === "sent" ? { sent: begun.n } : begun.why,
				),
			),
		team: (root) => fromRoam((call) => store.team({ channel, root }, call) as Promise<Team | null>),
		act: (root, act, args) => fromRoam((call) => actOnTeam(store, { channel, root }, act, args, call)),
		makeSession: (place, name, model) => sessionBy(ctx, place, name, model),
		instruct: Effect.fnUntraced(function* (session, name, text) {
			if (text.trim() === "") return;
			const there = yield* Effect.forEach(yield* instructionsOf(host, session), (thing) =>
				fromRoam((call) =>
					host.root(async (root) => {
						const its = { workspace: session, thing: thing as InstructionsId };
						return (await root.get(InstructionsKind.contract, its)).text?.value;
					}, call),
				),
			);
			// Those somebody else added are no reason to go without these.
			if (!there.includes(text)) yield* addInstructions(ctx, session, name, text);
		}),
		main: Effect.fnUntraced(function* (session) {
			const thing = yield* agentOf(host, session);
			const main = fromRoam((call) =>
				host.root(async (root) => {
					// The agent's thing is of this kind.
					const agent = await root.get(AgentKind.contract, { workspace: session, thing: thing as never });
					const its = withTicks(agent, "read");
					return its === undefined ? null : await until(its.main, (now) => now !== null, root);
				}, call),
			);
			return yield* Effect.map(Effect.timeoutOption(main, ACCESS_MS), Option.getOrNull);
		}),
		giveBack: Effect.fnUntraced(function* (session, on) {
			const party = { kind: "person", person: by.person } as const;
			for (const thing of on === "things" ? yield* madeIn(host, session) : [NO_THING]) {
				if (!(yield* ownRow(host, session, thing, by))) continue;
				const share = withTicks(yield* fromRoam(() => ctx.get(Workspace, { workspace: session })), "share");
				if (share === undefined) return yield* refusal("channels: no Share on this session");
				yield* fromRoam((call) => share.unsetRole({ party, ...(on === "things" ? { thing } : {}) }, call));
			}
			return;
		}),
		isBare: Effect.fnUntraced(function* (session) {
			for (const thing of [...(yield* madeIn(host, session)), NO_THING])
				if (yield* ownRow(host, session, thing, by)) return false;
			return true;
		}),
		lacks: Effect.fnUntraced(function* (place, session) {
			if ((yield* ticks(place))?.makes?.includes(SessionWorkspace.name) !== true) return "make";
			if (!(yield* mayInTime(host, session, by.person))) return "send";
			return (yield* ticks(session))?.ticks.includes("request") === true ? null : "request";
		}),
		strays: Effect.fnUntraced(function* (place, names, since) {
			const rows = yield* fromRoam(async (call) => {
				const { children } = await ctx.get(Workspace, { workspace: place });
				const watched = await children!.watch(call);
				const now = watched.value.rows;
				await watched.stop();
				return now;
			});
			const named = rows
				.filter(({ kind, name }) => kind === SessionWorkspace.name && names.includes(name))
				.map(({ workspace, name }) => ({ session: sessionOf(workspace), name }))
				.filter(({ session }) => madeAt(session) >= since);
			return yield* Effect.filter(
				named,
				Effect.fnUntraced(function* ({ session }) {
					if (yield* fromRoam((call) => store.isKnown({ session }, call))) return false;
					// Nobody gave it back: whoever made it for a team has written it down before that.
					return yield* ownRow(host, session, NO_THING, by);
				}),
			);
		}),
	});
}
