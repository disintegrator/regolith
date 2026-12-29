// The handle kind on the server, and which handle a caller means at a place.
import {
	callerKeyOf,
	type Ctx,
	type FacetHost,
	nullable,
	obj,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	type Static,
	str,
	ThingsList,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { type Brief, type HandleId, HandleKind } from "./contract.ts";
import { channelsPlugin } from "./plugin.ts";

/**
 * A brief as it is kept: a schema of our own, for a change of Pi Roam's own would make what is stored unreadable. The
 * contract checks what is written.
 */
const StoredBrief = obj({
	instructions: str(),
	model: nullable(obj({ provider: str(), model: str(), thinking: str() })),
});
type StoredBrief = Static<typeof StoredBrief>;

const EMPTY: StoredBrief = { instructions: "", model: null };

const BriefOf = channelsPlugin.thingValue(HandleKind, "brief", { version: 1, schema: StoredBrief, empty: EMPTY });

export function serveHandles(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, HandleKind, {
		values: [BriefOf],
		implement: ({ thing, self }) => {
			const brief = BriefOf.at(self, thing);
			return {
				// Only `change` and a make write it, both checked by the contract.
				brief: () => brief.value as Watchable<Brief>,
				change: (fields, ctx) => brief.update((now) => changed(now, fields), ctx),
			};
		},
		making: async ({ thing, input }, ctx) => {
			await BriefOf.start(thing, changed(EMPTY, input), ctx);
		},
	});
}

function changed(
	brief: StoredBrief,
	{
		instructions = brief.instructions,
		model = brief.model,
	}: { instructions?: string | undefined; model?: StoredBrief["model"] | undefined },
): StoredBrief {
	return { instructions, model };
}

/** What a caller gets at a place, by thing, as `givesTo` answers it: what is hidden from them there is not in it. */
export type Given = Readonly<
	Record<
		string,
		{ readonly kind: string; readonly name: string; readonly depth: number; readonly ticks: readonly string[] }
	>
>;

/** A handle a caller may use at a place. */
export type HandleHere = { readonly handle: HandleId; readonly name: string };

/** Handle `handle` as `given` has it; undefined where it is gone, disabled or not theirs to read. */
export function handleHere(given: Given, handle: HandleId): HandleHere | undefined {
	const answer = Object.hasOwn(given, handle) ? given[handle] : undefined;
	if (answer?.kind !== HandleKind.name || !answer.ticks.includes("read")) return undefined;
	return { handle, name: answer.name };
}

/** The handle named `name`: of several, the nearest one's; of several in one place, the first one made. */
export function handleNamed(given: Given, name: string): HandleHere | undefined {
	const [nearest] = Object.entries(given)
		// A key of `given` is a thing's id; `handleHere` looks at its kind.
		.flatMap(([thing, { depth }]) => {
			const here = handleHere(given, thing as HandleId);
			return here?.name === name ? [{ here, depth }] : [];
		})
		.toSorted((a, b) => byNearness({ ...a.here, depth: a.depth }, { ...b.here, depth: b.depth }));
	return nearest?.here;
}

/**
 * The handles that apply at `place` and that `ctx`'s caller, the agents of `session` below it, may read: the one a name
 * means first. They see a place above their session only by what comes down from it.
 */
export async function handlesAt(
	ctx: Ctx<PiRoamPrincipal>,
	things: Reference<typeof Things>,
	session: SessionId,
	place: WorkspaceId,
): Promise<HandleHere[]> {
	const listed = await ctx.get(ThingsList, { workspace: session, kind: HandleKind.name, from: "" });
	// The list is sent only while followed: one look, then let go.
	const watched = await listed.list.watch(ctx);
	const { rows } = watched.value;
	await watched.stop();
	const callerKey = callerKeyOf({ kind: "server" });
	const there = await Promise.all(
		rows
			.filter(({ hidden, ticks }) => !hidden && ticks.includes("read"))
			.map(async ({ thing, name }) => {
				// Not one of the session's own.
				const answer = await things.answerOf({ workspace: place, thing, callerKey }, ctx);
				return answer === null ? [] : [{ handle: thing as HandleId, name, depth: answer.depth }];
			}),
	);
	return there
		.flat()
		.toSorted(byNearness)
		.map(({ handle, name }) => ({ handle, name }));
}

/** The nearest place's first; in one place, the first one made: ids rise in the order things are made. */
const byNearness = (a: Placed, b: Placed): number => a.depth - b.depth || (a.handle < b.handle ? -1 : 1);
type Placed = { readonly handle: HandleId; readonly depth: number };
