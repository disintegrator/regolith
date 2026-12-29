// The handle kind on the server, and which handle a caller means at a place.
import {
	type FacetHost,
	nullable,
	obj,
	type PiRoamPrincipal,
	type Static,
	str,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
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
		// Ids rise in the order things are made.
		.toSorted((a, b) => a.depth - b.depth || (a.here.handle < b.here.handle ? -1 : 1));
	return nearest?.here;
}
