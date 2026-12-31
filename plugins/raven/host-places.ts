// Where a session's worker may run `raven host`: where a conversation of the session works, on a machine that lets the
// session's agents work there. Made of Pi Roam's registries; `raven-host.ts` runs the program.
import { method, type NativeWatchable, obj, str, TypedPath, unknown } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey, Location } from "@earendil-works/pi-roam/v1/harness";
import type { MachineProcessStarter } from "@earendil-works/pi-roam/v1/worker/environments";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { fromRoam, type RoamError } from "../../shared/roam.ts";
import { valuesOf } from "../../shared/watching.ts";
import { ravenPlugin } from "./plugin.ts";
import { elsewhere, HostPlace } from "./raven-host.ts";

/** The program of one place, shared by the pane and the agents' tools of the session. */
export const PlaceHost = ravenPlugin.local("place-host", {
	version: 1,
	params: { machine: MachineId, folder: TypedPath },
	members: { call: method(obj({ method: str(), input: unknown() }), unknown()) },
});

/** How long the program stays while it can't be told whether the agents still work there. As long as Pi keeps their tools. */
const UNKNOWN_LIMIT = "5 seconds";

/** A place as a caller names it: only a conversation that works there makes it a `Location`. */
export type Place = Readonly<Pick<Location, "machine">> & { readonly folder: string };

/** What the agents hold, as far as it is needed (`Holding`). */
type Held = {
	readonly things: ReadonlyMap<
		string,
		readonly {
			readonly thing: string;
			readonly granted: ReadonlySet<string>;
			readonly ref: { readonly state: NativeWatchable<{ readonly kind: string }> };
		}[]
	>;
};

/** What of the open harness is needed. */
export type Harness = Pick<OpenHarness, "env" | "ready"> & {
	readonly locations: NativeWatchable<Readonly<Record<ConversationKey, Location>>>;
};

export type Sources = {
	readonly harness: NativeWatchable<Harness | undefined>;
	readonly held: NativeWatchable<Held | undefined | null>;
	readonly processes: { readonly value: MachineProcessStarter };
};

/** `HostPlace` at `place`. */
export function placeAt(place: Place, { harness, held, processes }: Sources): HostPlace["Service"] {
	return HostPlace.of({
		starter: Effect.gen(function* () {
			const env = yield* environmentAt(place, harness);
			return (options, context) => processes.value.start(env, options, context);
		}),
		left: valuesOf(harness).pipe(
			Stream.switchMap((open) => (open === undefined ? Stream.succeed(undefined) : valuesOf(open.locations))),
			Stream.zipLatest(valuesOf(held)),
			Stream.switchMap(([locations, holding]) => working(place, locations, holding)),
			Stream.switchMap((works) => {
				if (works === "yes") return Stream.never;
				// While something reloads nobody says that the agents left. It is over soon, or it is no reload.
				return Stream.fromEffect(works === "no" ? Effect.void : Effect.sleep(UNKNOWN_LIMIT));
			}),
			Stream.runHead,
			Effect.asVoid,
		),
	});
}

/** The environment at `place`; refused where no conversation works now, or the machine doesn't let the agents. */
export const environmentAt = Effect.fnUntraced(function* (place: Place, harness: Sources["harness"]) {
	const open = yield* openHarness(harness);
	// A worker that has just started holds its machines a moment later.
	yield* fromRoam((ctx) => open.ready(ctx));
	const location = locationOf(place, open.locations.value);
	if (location === undefined) return yield* elsewhere();
	const env = yield* fromRoam((ctx) => open.env(location, ctx));
	return env ?? (yield* elsewhere());
});

/** The open harness, once it is open. */
export function openHarness<H>(harness: NativeWatchable<H | undefined>) {
	return valuesOf(harness).pipe(
		Stream.filter((open) => open !== undefined),
		Stream.runHead,
		Effect.flatMap(Option.match({ onNone: () => Effect.fail(elsewhere()), onSome: (open) => Effect.succeed(open) })),
	);
}

type Works = "yes" | "no" | "unknown";

/** The location of a conversation that works at `place`. */
function locationOf({ machine, folder }: Place, locations: Readonly<Record<ConversationKey, Location>>) {
	return Object.values(locations).find((at) => at.machine === machine && at.folder === folder);
}

/** Whether the agents work at `place`, as far as the harness's locations and what they hold tell, now and later. */
function working(
	place: Place,
	locations: Readonly<Record<ConversationKey, Location>> | undefined,
	holding: Held | undefined | null,
): Stream.Stream<Works, RoamError> {
	if (locations === undefined || holding == null) return Stream.succeed("unknown");
	if (locationOf(place, locations) === undefined) return Stream.succeed("no");
	const found = [...holding.things.values()].flat().find(({ thing }) => thing === place.machine);
	if (found?.granted.has("work") !== true) return Stream.succeed("no");
	return valuesOf(found.ref.state).pipe(
		Stream.map(({ kind }): Works => (kind === "live" ? "yes" : kind === "loading" ? "unknown" : "no")),
	);
}
