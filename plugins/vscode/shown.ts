// What the page's address says a session shows beside its chat: a file in the File pane, or the changes of a
// conversation. The address is the coding app's (`…/<session>/-/~side/<part>/<piece…>`, as Pi Roam documents it), so a
// session shown inside another app says nothing here. Pure.
import { checkValue, segmentsPath, type SessionId } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { FilePane } from "@earendil-works/pi-roam/v1/web/files";
import { ChangesPaneToken } from "@earendil-works/pi-roam/v1/web/vcs";
import type { Route } from "@earendil-works/pi-roam/v1/web/kit";

export type ShownFile = { readonly machine: MachineId; readonly path: string };

export type ShownBeside = {
	readonly file?: ShownFile;
	readonly changesOf?: ConversationKey;
};

const NOTHING: ShownBeside = {};

export function shownBeside(session: SessionId, route: Route): ShownBeside {
	if (route.kind !== "target" || route.target.kind !== "workspace" || route.target.workspace !== session)
		return NOTHING;
	const [side, part, first, ...rest] = route.piece;
	if (side !== "~side" || first === undefined) return NOTHING;
	if (part === ChangesPaneToken.part)
		return checkValue(ConversationKey, first) === undefined ? { changesOf: first as ConversationKey } : NOTHING;
	if (part !== FilePane.part || checkValue(MachineId, first) !== undefined) return NOTHING;
	const path = segmentsPath(rest);
	return path === undefined ? NOTHING : { file: { machine: first as MachineId, path } };
}
