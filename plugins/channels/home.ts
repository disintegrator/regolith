// Where a channel lives and where to open it, on the page: it may be seen from a session or a place below.
import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { locatedThing, type Target, useLocate } from "@earendil-works/pi-roam/v1/web";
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

/** The way into a channel that is seen from `workspace`: where to open it, and its name. */
export type WayIn = { readonly workspace: WorkspaceId; readonly name: string };

/**
 * A channel is opened where it lives, wherever it is come upon: the sidebar marks it by that address. For who has no role
 * there, a member's Global channel, it stays with the place it is seen from; out of a session that is the place the
 * session is in, or the session itself for a guest of it alone. Null: the reader can't read it from here.
 */
export function useWayIn(workspace: WorkspaceId, thing: ThingId): WayIn | null | undefined {
	const target = useMemo<Target>(() => ({ kind: "thing", workspace, thing }), [workspace, thing]);
	const at = useLocate(target);
	if (at.kind === "loading") return undefined;
	const row = at.kind === "ready" ? locatedThing(at) : undefined;
	if (at.kind !== "ready" || row === undefined || !row.letIn || row.hidden) return null;
	const home = at.path.find((place) => place.workspace === row.from);
	const around = at.path.at(-1)?.kind === SessionWorkspace.name ? at.path.at(-2) : undefined;
	const place = [home, around].find((each) => each?.present === true);
	return { workspace: place?.workspace ?? workspace, name: row.name };
}
