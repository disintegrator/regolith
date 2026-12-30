// The server's `Kickoff`: the store, and Pi Roam's calls made as the person whose call it is. Everything is looked up
// where the channel lives, wherever they see it from: a Global channel seen from a project stays a Global one.
import {
	type CallerKey,
	type Ctx,
	type Host,
	isChordError,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	sessionOf,
	ThingsList,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { InstructionsKind } from "@earendil-works/pi-roam/v1/prompt";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { callerKey, type Things } from "@earendil-works/pi-roam/v1/server";
import { listOffers } from "@earendil-works/pi-roam/v1/server/providers";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type SendPart, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { denial, fromRoam, refusal, type RoamError } from "../../shared/roam.ts";
import { mayInTime } from "./access.ts";
import { type ChannelId, type HandleId, HandleKind, type Settings } from "./contract.ts";
import { handleHere } from "./handles.ts";
import { messages } from "./messages.ts";
import { homeOf } from "./places.ts";
import { livesInGlobal } from "./settings.ts";
import { Kickoff, placesIn, type Pressed } from "./starting.ts";
import type { ChannelStore } from "./store.ts";

/** The channel as the caller sees it from `workspace`, and the server's objects a kick-off needs. */
export type KickoffAt = {
	readonly workspace: WorkspaceId;
	readonly channel: ChannelId;
	readonly host: Pick<Host<PiRoamPrincipal>, "root">;
	readonly things: Reference<typeof Things>;
	readonly store: Reference<typeof ChannelStore>;
	readonly settings: () => Settings;
};

/** How long the check for a model waits for the providers' lists. */
const MODELS_MS = 3000;

const SERVER = callerKey({ kind: "server" });

const mayNotStart = denial("channels: no Make of a session here", { message: messages.message("mayNotStart") });
const handleGone = refusal("channels: no such handle here", { message: messages.message("handleGone") });

/** `place` as the caller holds it, with the right to make a session there. */
const makerAt = Effect.fnUntraced(function* (ctx: Ctx<PiRoamPrincipal>, place: WorkspaceId) {
	const held = yield* fromRoam(() => ctx.get(Workspace, { workspace: place })).pipe(
		Effect.catchIf(
			({ cause }) => isChordError(cause, "forbidden"),
			() => Effect.fail(mayNotStart),
		),
	);
	const make = withTicks(held, "make");
	if (make === undefined || held.makes?.value.includes(SessionWorkspace.name) !== true) return yield* mayNotStart;
	return make;
});

/** Makes a session as the caller: never as the server, whom Pi Roam refuses nothing. */
export const sessionBy = Effect.fnUntraced(function* (
	ctx: Ctx<PiRoamPrincipal>,
	place: WorkspaceId,
	name: string,
	model: ModelChoice | null,
) {
	const make = yield* makerAt(ctx, place);
	const input = model === null ? {} : { model };
	const made = yield* fromRoam((call) => make.makeWorkspace({ kind: SessionWorkspace.name, name, input }, call));
	return sessionOf(made.workspace);
});

/** Gives `session` instructions `text`, called `name`, as the caller, unless it has some. */
const instructBy = Effect.fnUntraced(function* (
	ctx: Ctx<PiRoamPrincipal>,
	session: SessionId,
	name: string,
	text: string,
) {
	if (text.trim() === "") return;
	const there = yield* fromRoam(async (call) => {
		const list = await ctx.get(ThingsList, { workspace: session, kind: InstructionsKind.name, from: "here" });
		const watched = await list.list.watch(call);
		const { rows } = watched.value;
		await watched.stop();
		return rows.length > 0;
	});
	if (!there) yield* addInstructions(ctx, session, name, text);
});

/** Adds instructions `text`, called `name`, to those `session` has, as the caller. */
export const addInstructions = Effect.fnUntraced(function* (
	ctx: Ctx<PiRoamPrincipal>,
	session: SessionId,
	name: string,
	text: string,
) {
	const make = withTicks(yield* fromRoam(() => ctx.get(Workspace, { workspace: session })), "make");
	if (make === undefined) return yield* mayNotStart;
	yield* fromRoam((call) => make.makeThing({ kind: InstructionsKind.name, name, input: { text } }, call));
	return;
});

type Roots = Pick<Host<PiRoamPrincipal>, "root">;

/** What new sessions in `place` start with. */
export const defaultsIn = (host: Roots, place: WorkspaceId) =>
	fromRoam((call) => host.root((root) => nearestDefaults(place, root), call));

/** Whether new agents in `place` can have `model`. Providers that take long to list their models keep nobody from starting. */
export const isOffered = (host: Roots, place: WorkspaceId, model: ModelChoice) =>
	fromRoam((call) =>
		host.root(
			async (root) => listOffers(await root.get(SessionModels, { workspace: place, agents: "new" }), model, root),
			call,
		),
	).pipe(Effect.timeoutOption(MODELS_MS), Effect.map(Option.getOrElse(() => true)));

export function kickoff(
	{ workspace, channel, host, things, store, settings }: KickoffAt,
	ctx: Ctx<PiRoamPrincipal>,
): Kickoff["Service"] {
	const caller = ctx.principal === undefined ? undefined : callerKey(ctx.principal);

	const home = homeOf(things, workspace, channel);

	const isGlobal = livesInGlobal(things, channel);

	const nameAt = Effect.fnUntraced(function* (place: WorkspaceId, handle: HandleId, callerKey: CallerKey) {
		const answer = yield* fromRoam((call) => things.answerOf({ workspace: place, thing: handle, callerKey }, call));
		const here = answer === null ? undefined : handleHere({ [handle]: answer }, handle);
		return here === undefined ? yield* handleGone : here.name;
	});

	/** The handle's name, where it applies at `place` for the caller and the channel can have it. */
	const named = Effect.fnUntraced(function* (place: WorkspaceId, handle: HandleId) {
		if (caller === undefined) return yield* handleGone;
		const name = yield* nameAt(place, handle, caller);
		// A project's own is no Global channel's. Asked as the server: someone with a role in the project alone sees what
		// is Global only through it.
		if (yield* isGlobal) yield* nameAt(yield* home, handle, SERVER);
		return name;
	});

	const maker = (place: WorkspaceId) => makerAt(ctx, place);

	/**
	 * The project a message in a Global channel names. Asked by the caller's own hold alone, and first of all: for one
	 * they don't see, or that isn't there, the refusal is that for one they may not start work in.
	 */
	const project = Effect.fnUntraced(function* (parts: readonly SendPart[]) {
		const places = yield* Effect.forEach(placesIn(parts), (workspace) =>
			fromRoam(async () => {
				const { kind, name } = (await ctx.get(Workspace, { workspace })).info.value;
				return { place: workspace, placeName: name, isProject: kind === Project.name };
			}).pipe(
				Effect.catchIf(
					({ cause }) => isChordError(cause, "forbidden") || isChordError(cause, "invalid"),
					() => Effect.succeed({ place: workspace, placeName: null, isProject: true }),
				),
			),
		);
		const [first, second] = places.filter(({ isProject }) => isProject);
		if (first === undefined || second !== undefined)
			return yield* refusal("channels: not one project named", { message: messages.message("nameProject") });
		return first;
	});

	return Kickoff.of({
		run: (root) =>
			fromRoam((call) => store.runs.one.page({ channel, root }, 1, call)).pipe(
				Effect.map(({ items }) => items[0] ?? null),
			),
		// A Global one as they have it from where they see the channel.
		named: (handle) =>
			Effect.flatMap(isGlobal, (global) =>
				Effect.flatMap(global ? Effect.succeed(workspace) : home, (place) => named(place, handle)),
			),
		ready: Effect.fnUntraced(function* (handle, parts) {
			const { place, placeName } = (yield* isGlobal)
				? yield* project(parts)
				: { place: yield* home, placeName: null };
			yield* maker(place);
			const name = yield* named(place, handle);
			const brief = yield* fromRoam(async () => {
				const held = await ctx.get(HandleKind.contract, { workspace: place, thing: handle });
				return held.brief!.value;
			});
			// Without a model the session would be made, and fail at once.
			const model = brief.model ?? (yield* defaultsIn(host, place)).model;
			const noModel = refusal("channels: no model here", { message: messages.message("noModel", name) });
			if (model === null) return yield* noModel;
			// At worst the run says it had none.
			const offered = yield* isOffered(host, place, model);
			if (!offered)
				return yield* brief.model === null
					? noModel
					: refusal("channels: the handle's model isn't offered", {
							message: messages.message("modelGone", name),
						});
			return { handle, name, brief, model, cap: settings().cap, place, placeName };
		}),
		button: (n, id) =>
			fromRoam((call) => store.actions.one.page({ channel, n, id }, 1, call)).pipe(
				Effect.map(({ items }) => items[0] ?? null),
			),
		threadOf: (n, id) => fromRoam((call) => store.threadOf({ channel, n, id }, call)),
		begin: ({ parts, pressed, request, ...message }, by, { handle, name, cap }) =>
			fromRoam((call) =>
				store.begin(
					{
						message: {
							...message,
							...buttonOf(channel, pressed),
							...(request === null ? {} : { request }),
							channel,
							parts: [...parts],
						},
						beginning: {
							handle,
							handleName: name,
							startedBy: { person: by.person, name: by.name },
							cap,
						},
					},
					call,
				),
			).pipe(
				Effect.map((begun) =>
					begun.kind === "begun" ? begun.n : begun.kind === "sent" ? { sent: begun.n } : begun.why,
				),
			),
		beginAgain: (root, cap) => fromRoam((call) => store.beginAgain({ channel, root, cap }, call)),
		words: (n) => fromRoam((call) => store.words({ channel, n }, call)),
		makeSession: (name, { place, brief: { model } }) => sessionBy(ctx, place, name, model),
		link: (root, session) => done((call) => store.link({ channel, root, session }, call)),
		instruct: (session, { name, brief }) => instructBy(ctx, session, `@${name}`, brief.instructions),
		queue: (root, n) => done((call) => store.queue({ channel, root, n, whenBusy: "followUp" }, call)),
		followUp: ({ parts, pressed, request, ...message }) =>
			fromRoam((call) =>
				store.followUp(
					{
						...message,
						...buttonOf(channel, pressed),
						...(request === null ? {} : { request }),
						channel,
						parts: [...parts],
					},
					call,
				),
			),
		maySend: (session, person) => mayInTime(host, session, person),
		isArchived: (session) =>
			fromRoam((call) => things.archivedOf({ workspaces: [session] }, call)).pipe(
				Effect.map(([found]) => found?.archived === true),
			),
		couldNotStart: (root, reason) => done((call) => store.couldNotStart({ channel, root, reason }, call)),
	});
}

const done = (call: Parameters<typeof fromRoam>[0]): Effect.Effect<void, RoamError> => Effect.asVoid(fromRoam(call));

const buttonOf = (channel: ChannelId, pressed: Pressed | null) =>
	pressed === null ? {} : { pressed: { channel, n: pressed.n, id: pressed.id } };
