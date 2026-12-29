// Where a channel lives, on the page: it may be seen from a session or a place below.
import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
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
