// Where a channel lives and where to open it, on the page: it may be seen from a session or a place below.
import { PI_WORKSPACE, type RolePlaceRow, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { locatedThing, type Target, useLocate, useRolePlaces } from "@earendil-works/pi-roam/v1/web";
import { useMemo } from "react";

/** The place `thing`, seen from `workspace`, lives in, and whether that is Global; undefined while it isn't known. */
export function useHome(
	workspace: WorkspaceId,
	thing: ThingId,
): { readonly workspace: WorkspaceId; readonly isGlobal: boolean } | undefined {
	const target = useMemo<Target>(() => ({ kind: "thing", workspace, thing }), [workspace, thing]);
	const at = useLocate(target);
	if (at.kind !== "ready") return undefined;
	const home = locatedThing(at)?.from ?? workspace;
	return { workspace: home, isGlobal: at.path[0]?.workspace === home };
}

/** The tick a channel's writers have. */
const WRITE = "write";

/** What reaches a role that may write in a channel. */
const WRITERS: readonly RolePlaceRow["role"][] = ["admin", "editor", "participant"];

const CONTAINERS = { containers: true } as const;

/**
 * Where someone who may only read in Global can write in its channels: the place below it where their role is highest, the
 * first of several. Undefined: there is none, or they have no role in Global, or one that writes.
 */
export function writingPlace(places: readonly RolePlaceRow[]): RolePlaceRow | undefined {
	const inGlobal = places.find(({ workspace, path }) => path[0]?.workspace === workspace);
	if (inGlobal === undefined || WRITERS.includes(inGlobal.role)) return undefined;
	const below = WRITERS.map((role) => places.find((place) => place.role === role));
	return below.find((place) => place !== undefined);
}

/** The channel as it is seen from `workspace`; null: it can't be read from there. */
function useSeen(workspace: WorkspaceId | undefined, thing: ThingId) {
	const target = useMemo<Target | undefined>(
		() => (workspace === undefined ? undefined : { kind: "thing", workspace, thing }),
		[workspace, thing],
	);
	const at = useLocate(target);
	return useMemo(() => {
		if (workspace === undefined) return null;
		if (at.kind === "loading") return undefined;
		const row = at.kind === "ready" ? locatedThing(at) : undefined;
		return at.kind !== "ready" || row === undefined || !row.letIn || row.hidden
			? null
			: { workspace, row, path: at.path };
	}, [at, workspace]);
}

/** The way into a channel that is seen from `workspace`: where to open it, and its name. */
export type WayIn = { readonly workspace: WorkspaceId; readonly name: string };

/**
 * A channel is opened where it lives, wherever it is come upon: the sidebar marks it by that address. But only where the
 * reader has every right there that they have here: a role in a project may let them write in a Global channel that they
 * can only read in Global. Then it stays here, and who can't write here either is taken to where they can. Out of a
 * session it is opened at the place the session is in, or through the session for a guest of it alone. Null: the reader
 * can't read it from here.
 */
export function useWayIn(workspace: WorkspaceId, thing: ThingId): WayIn | null | undefined {
	const here = useSeen(workspace, thing);
	const path = here?.path ?? [];
	const present = (id: WorkspaceId | null | undefined) =>
		path.some((place) => place.workspace === id && place.present) && id !== workspace ? id! : undefined;
	const home = useSeen(present(here?.row.from), thing);
	const around = useSeen(
		path.at(-1)?.kind === SessionWorkspace.name ? present(path.at(-2)?.workspace) : undefined,
		thing,
	);
	const isGlobal = path[0]?.workspace === (here?.row.from ?? workspace);
	const places = useRolePlaces(PI_WORKSPACE, CONTAINERS);
	const writing = isGlobal && places.kind === "ready" ? writingPlace(places.rows)?.workspace : undefined;
	const elsewhere = useSeen(writing === workspace ? undefined : writing, thing);
	if (here === null) return null;
	if (here === undefined || home === undefined || around === undefined || elsewhere === undefined) return undefined;
	if (isGlobal && places.kind === "loading") return undefined;
	const rights = here.row.ticks;
	const ways = [home, around, here, elsewhere].filter(
		(way) => way !== null && rights.every((tick) => way.row.ticks.includes(tick)),
	);
	const way = ways.find((each) => each?.row.ticks.includes(WRITE)) ?? ways[0] ?? here;
	return { workspace: way.workspace, name: here.row.name };
}
