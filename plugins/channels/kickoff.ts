// The server's `Kickoff`: the store, and Pi Roam's calls made as the person whose call it is. Everything is looked up
// where the channel lives, wherever they see it from: a Global channel seen from a project stays a Global one.
import {
	type Ctx,
	type Host,
	isChordError,
	type PiRoamPrincipal,
	type Reference,
	sessionOf,
	ThingsList,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { InstructionsKind } from "@earendil-works/pi-roam/v1/prompt";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { callerKey, type Things } from "@earendil-works/pi-roam/v1/server";
import { listOffers } from "@earendil-works/pi-roam/v1/server/providers";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { denial, fromRoam, refusal, type RoamError } from "../../shared/roam.ts";
import { maySend } from "./access.ts";
import { type ChannelId, type HandleId, HandleKind, type Settings } from "./contract.ts";
import { handleHere } from "./handles.ts";
import { messages } from "./messages.ts";
import { ACCESS_MS } from "./pace.ts";
import { Kickoff, type Pressed } from "./starting.ts";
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

export function kickoff(
	{ workspace, channel, host, things, store, settings }: KickoffAt,
	ctx: Ctx<PiRoamPrincipal>,
): Kickoff["Service"] {
	const caller = ctx.principal === undefined ? undefined : callerKey(ctx.principal);

	/** The place the channel lives in. */
	const home = fromRoam(async (call): Promise<WorkspaceId> => {
		const [here, seen] = await Promise.all([
			things.answerOf({ workspace, thing: workspace, callerKey: SERVER }, call),
			things.answerOf({ workspace, thing: channel, callerKey: SERVER }, call),
		]);
		const depth = seen?.depth ?? 0;
		// The places above, the nearest first: the server is let in on each.
		const place = depth === 0 ? workspace : here?.above?.[depth - 1];
		if (place === undefined) throw new Error(`channels: ${channel} is nowhere above ${workspace}`);
		return place;
	});

	const named = Effect.fnUntraced(function* (place: WorkspaceId, handle: HandleId) {
		if (caller === undefined) return yield* handleGone;
		const answer = yield* fromRoam((call) =>
			things.answerOf({ workspace: place, thing: handle, callerKey: caller }, call),
		);
		const here = answer === null ? undefined : handleHere({ [handle]: answer }, handle);
		return here === undefined ? yield* handleGone : here.name;
	});

	/** `place` as the caller holds it, with the right to make a session there. */
	const maker = Effect.fnUntraced(function* (place: WorkspaceId) {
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

	return Kickoff.of({
		run: (root) =>
			fromRoam((call) => store.runs.one.page({ channel, root }, 1, call)).pipe(
				Effect.map(({ items }) => items[0] ?? null),
			),
		named: (handle) => Effect.flatMap(home, (place) => named(place, handle)),
		ready: Effect.fnUntraced(function* (handle) {
			const place = yield* home;
			if (place === (yield* fromRoam((call) => things.pi({}, call))))
				return yield* refusal("channels: a Global channel", { message: messages.message("notFromGlobal") });
			yield* maker(place);
			const name = yield* named(place, handle);
			const brief = yield* fromRoam(async () => {
				const held = await ctx.get(HandleKind.contract, { workspace: place, thing: handle });
				return held.brief!.value;
			});
			// Without a model the session would be made, and fail at once.
			const model =
				brief.model ??
				(yield* fromRoam((call) => host.root(async (root) => (await nearestDefaults(place, root)).model, call)));
			const noModel = refusal("channels: no model here", { message: messages.message("noModel", name) });
			if (model === null) return yield* noModel;
			const offered = yield* fromRoam((call) =>
				host.root(
					async (root) =>
						listOffers(await root.get(SessionModels, { workspace: place, agents: "new" }), model, root),
					call,
				),
			).pipe(
				// Providers that take long to list their models keep nobody from starting: at worst the run says it had none.
				Effect.timeoutOption(MODELS_MS),
				Effect.map(Option.getOrElse(() => true)),
			);
			if (!offered)
				return yield* brief.model === null
					? noModel
					: refusal("channels: the handle's model isn't offered", {
							message: messages.message("modelGone", name),
						});
			return { handle, name, brief, cap: settings().cap };
		}),
		button: (n, id) =>
			fromRoam((call) => store.actions.one.page({ channel, n, id }, 1, call)).pipe(
				Effect.map(({ items }) => items[0] ?? null),
			),
		threadOf: (n, id) => fromRoam((call) => store.threadOf({ channel, n, id }, call)),
		begin: ({ parts, pressed, ...message }, by, { handle, name, cap }) =>
			fromRoam((call) =>
				store.begin(
					{
						message: { ...message, ...buttonOf(channel, pressed), channel, parts: [...parts] },
						beginning: {
							handle,
							handleName: name,
							startedBy: { person: by.person, name: by.name },
							cap,
						},
					},
					call,
				),
			).pipe(Effect.map((begun) => (begun.kind === "begun" ? begun.n : begun.why))),
		beginAgain: (root, cap) => fromRoam((call) => store.beginAgain({ channel, root, cap }, call)),
		words: (n) => fromRoam((call) => store.words({ channel, n }, call)),
		makeSession: Effect.fnUntraced(function* (name, model) {
			// Never as the server, whom Pi Roam refuses nothing.
			const make = yield* maker(yield* home);
			const input = model === null ? {} : { model };
			const made = yield* fromRoam((call) => make.makeWorkspace({ kind: SessionWorkspace.name, name, input }, call));
			return sessionOf(made.workspace);
		}),
		link: (root, session) => done((call) => store.link({ channel, root, session }, call)),
		instruct: Effect.fnUntraced(function* (session, { name, brief }) {
			if (brief.instructions.trim() === "") return;
			const there = yield* fromRoam(async (call) => {
				const list = await ctx.get(ThingsList, { workspace: session, kind: InstructionsKind.name, from: "here" });
				const watched = await list.list.watch(call);
				const { rows } = watched.value;
				await watched.stop();
				return rows.length > 0;
			});
			if (there) return;
			const make = withTicks(yield* fromRoam(() => ctx.get(Workspace, { workspace: session })), "make");
			if (make === undefined) return yield* mayNotStart;
			yield* fromRoam((call) =>
				make.makeThing(
					{ kind: InstructionsKind.name, name: `@${name}`, input: { text: brief.instructions } },
					call,
				),
			);
		}),
		queue: (root, n) => done((call) => store.queue({ channel, root, n, whenBusy: "followUp" }, call)),
		followUp: ({ parts, pressed, ...message }) =>
			fromRoam((call) =>
				store.followUp({ ...message, ...buttonOf(channel, pressed), channel, parts: [...parts] }, call),
			),
		maySend: (session, person) =>
			maySend(host, session, person).pipe(
				Effect.timeoutOption(ACCESS_MS),
				Effect.map(Option.getOrElse(() => false)),
			),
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
