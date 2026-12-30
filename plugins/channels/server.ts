import {
	type Ctx,
	defineFacet,
	type PiRoamPrincipal,
	type Reference,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { serveMarks, serveSelections, ServerRuntime, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import * as Effect from "effect/Effect";
import { denial, fromRoam, refusal, runRoam } from "../../shared/roam.ts";
import { mayInTime } from "./access.ts";
import { allowance } from "./allowance.ts";
import { channelLog } from "./channel-log.ts";
import { ChannelRow, serveChannelRow } from "./channel-row.ts";
import { type Author, ChannelKind, ChannelsBelow, PAGE, ReadUpTo, type Settings } from "./contract.ts";
import { serveSessionFacts } from "./facts.ts";
import { serveHandles } from "./handles.ts";
import { serveKeeper } from "./keeper.ts";
import { kickoff } from "./kickoff.ts";
import { loadMore, serveThread } from "./lists.ts";
import { serveMailroom } from "./mailroom.ts";
import { messages } from "./messages.ts";
import { ChannelLog, say, sayAsAgent, type Post } from "./posting.ts";
import { serveOrigins } from "./origins.ts";
import { press } from "./pressing.ts";
import { Library, read } from "./reading.ts";
import { authorKey } from "./sends.ts";
import { serveSeatDesk } from "./team-desk.ts";
import { serveTeamKeeper, TeamKeeper } from "./team-keeper.ts";
import { teamKickoff } from "./team-kickoff.ts";
import { startTeam, TeamKickoff } from "./team-starting.ts";
import { goOnTeam, holdTeam } from "./team-steering.ts";
import { answerQuestion, sayTo, TeamThread, teamThread } from "./team-posting.ts";
import { serveSettings, SettingsOf } from "./settings.ts";
import { handlesIn, Kickoff, tryAgain } from "./starting.ts";
import { ChannelStore, serveStore } from "./store.ts";

// A page has lists of its own.
const onlyAgentsRead = denial("channels: only a session's agents read it so", {
	message: messages.message("noAccess"),
});

// What answers a question goes to its team.
const noTeamNamed = Effect.fail(
	refusal("channels: an answer that names no team", { message: messages.message("noTeam") }),
);

export default defineFacet((host) => {
	const posts = allowance();
	serveStore(host);
	serveChannelRow(host);
	serveThread(host);
	serveHandles(host);
	serveSettings(host);
	serveKeeper(host);
	serveTeamKeeper(host);
	serveSeatDesk(host);
	serveMailroom(host);
	serveSessionFacts(host);
	serveOrigins(host);
	serveMarks(host, [ReadUpTo]);
	serveSelections(host, [ChannelsBelow]);
	thingServer(host, ChannelKind, {
		// Of a page from before: what it leaves out is left out still.
		accepts: { 1: { methods: { post: { args: (post) => post }, press: { args: (button) => button } } } },
		values: [SettingsOf],
		implement: ({ thing: channel, workspace, self }) => {
			const store = self.get(ChannelStore, {});
			const row = self.get(ChannelRow, {});
			const top = self.list("messages", [[store.top.of, { channel }]], { first: PAGE });
			const teams = self.list("teams", [[store.teams.of, { channel }]], { first: PAGE });
			const runs = self.list("runs", [[store.runs.of, { channel }]], { first: PAGE });
			// Only `configure` writes them, checked by the contract.
			const settings = SettingsOf.at(self, channel);
			const shown = settings.value as Watchable<Settings>;
			const things = self.get(Things, {});
			const runtime = self.registry(ServerRuntime);
			const kickoffFor = (ctx: Ctx<PiRoamPrincipal>) =>
				kickoff({ workspace, channel, host: runtime.value.host, things, store, settings: () => shown.value }, ctx);
			const keeper = self.get(TeamKeeper, {});
			const teamKickoffFor = (ctx: Ctx<PiRoamPrincipal>) => {
				const at = { workspace, channel, host: runtime.value.host, things, store, settings: () => shown.value };
				// Only a person's call gets as far as this.
				return teamKickoff(at, keeper, ctx, authorOf(ctx.principal) as Extract<Author, { kind: "person" }>);
			};
			const postingFor =
				(ctx: Ctx<PiRoamPrincipal>) =>
				<A, E>(effect: Effect.Effect<A, E, Kickoff | ChannelLog | TeamKickoff | TeamThread>) =>
					effect.pipe(
						Effect.provideService(Kickoff, kickoffFor(ctx)),
						Effect.provideService(TeamKickoff, teamKickoffFor(ctx)),
						Effect.provideService(TeamThread, teamThread({ channel, host: runtime.value.host, store })),
						Effect.provideServiceEffect(ChannelLog, channelLog({ workspace, channel, store, row }, ctx)),
					);
			/** The way of a post, by whom it says it is for. */
			const posted = Effect.fnUntraced(function* (author: Author, post: Post) {
				if (post.to?.kind === "start") return yield* startShown(author, post.to.handles, post);
				if (post.to !== undefined) return yield* sayTo(author, post.to, post);
				if (post.answers !== undefined) return yield* noTeamNamed;
				return yield* author.kind === "agent" ? sayAsAgent(author, post, posts, channel) : say(author, post);
			});
			return {
				messages: () => top.value,
				runs: () => runs.value,
				teams: () => teams.value,
				settings: () => shown,
				more: ({ to }, ctx) => loadMore(top, to, ctx, runs, teams),
				history: (page, ctx) => {
					const { principal } = ctx;
					if (principal?.kind !== "worker") return runRoam(onlyAgentsRead, ctx);
					const library = Library.of({
						older: (root, before, limit) =>
							fromRoam((call) => store.older({ channel, root, before, limit }, call)),
						threadOf: (n) => fromRoam((call) => store.rootOf({ channel, n }, call)),
						maySend: (person) => mayInTime(runtime.value.host, principal.session, person),
					});
					return runRoam(read(page).pipe(Effect.provideService(Library, library)), ctx);
				},
				configure: ({ answers, cap }, ctx) =>
					settings.update((now) => ({ answers: answers ?? now.answers, cap: cap ?? now.cap }), ctx),
				tryAgain: ({ root }, ctx) =>
					runRoam(
						tryAgain(root, authorOf(ctx.principal)).pipe(
							Effect.as(null),
							Effect.provideService(Kickoff, kickoffFor(ctx)),
						),
						ctx,
					),
				post: (post, ctx) =>
					runRoam(
						Effect.flatMap(authorIn(store, ctx.principal), (author) => posted(author, post)).pipe(
							postingFor(ctx),
						),
						ctx,
					),
				lookup: async ({ requestId }, ctx) => {
					const n = await store.lookup({ channel, author: authorKey(authorOf(ctx.principal)), requestId }, ctx);
					return n === 0 ? null : n;
				},
				holdTeam: ({ root, how }, ctx) =>
					runRoam(
						holdTeam(root, how, authorOf(ctx.principal)).pipe(
							Effect.map((unconfirmed) => ({ unconfirmed: [...unconfirmed] })),
							postingFor(ctx),
						),
						ctx,
					),
				goOnTeam: ({ root, id }, ctx) =>
					runRoam(goOnTeam(root, id, authorOf(ctx.principal)).pipe(Effect.as(null), postingFor(ctx)), ctx),
				answer: (answer, ctx) =>
					runRoam(answerQuestion(authorOf(ctx.principal), answer).pipe(postingFor(ctx)), ctx),
				press: (button, ctx) =>
					runRoam(press(authorOf(ctx.principal), button, workspace).pipe(postingFor(ctx)), ctx),
			};
		},
		deleted: async (channel, ctx) => {
			await (await ctx.get(ChannelStore, {})).clear({ channel }, ctx);
		},
	});
});

/** Starts a team for `author`, of the handles they were shown and no other. */
const startShown = Effect.fnUntraced(function* (author: Author, shown: readonly string[], post: Post) {
	if (author.kind !== "person")
		return yield* denial("channels: only people start a team", { message: messages.message("onlyPeopleTeam") });
	const named = handlesIn(post.parts);
	if (named.length !== new Set(shown).size || named.some((handle) => !shown.includes(handle)))
		return yield* refusal("channels: other handles than were shown", {
			message: messages.message("teamHandlesDiffer"),
		});
	return yield* startTeam(author, post);
});

/** Who a call's message is by: its own link says it, never the message. */
function authorOf(principal: PiRoamPrincipal | undefined): Author {
	switch (principal?.kind) {
		case "person":
			return { kind: "person", person: principal.person, name: principal.name };
		case "worker":
			// `authorIn` knows its handle's name.
			return { kind: "agent", session: principal.session, handle: "" };
		default:
			return { kind: "plugin" };
	}
}

/** `authorOf`, an agent's with the name of the handle its session was started with, if a channel started it. */
const authorIn = Effect.fnUntraced(function* (
	store: Reference<typeof ChannelStore>,
	principal: PiRoamPrincipal | undefined,
) {
	const author = authorOf(principal);
	if (author.kind !== "agent") return author;
	const run = yield* fromRoam((ctx) => store.runOf({ session: author.session }, ctx));
	return { ...author, handle: run?.handleName ?? "" };
});
