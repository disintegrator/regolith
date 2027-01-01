import {
	arr,
	bool,
	method,
	nullable,
	obj,
	Server,
	SessionId,
	str,
	TypedPath,
	WorkspaceId,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { worktreesPlugin } from "./plugin.ts";

export const SCRIPT_MAX = 16384;
export const BRANCH_MAX = 120;
export const Script = str({ max: SCRIPT_MAX });
export const Scripts = obj({ setup: Script, teardown: Script });
export type Scripts = Static<typeof Scripts>;
export const ProjectKey = { workspace: WorkspaceId, machine: MachineId };
export const Settings = obj({
	scripts: nullable(Scripts),
	failed: arr(obj({ session: SessionId, folder: str(), branch: str(), tornDown: bool() })),
});
export type Settings = Static<typeof Settings>;
export const Worktrees = worktreesPlugin.remote("worktrees", {
	version: 2,
	params: { ...ProjectKey, draft: str() },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		read: method(obj({}), Settings),
		save: method(Scripts),
		retryCleanup: method(obj({ session: SessionId })),
		create: method(obj({ folder: TypedPath, branch: str({ min: 1, max: BRANCH_MAX }) }), obj({ folder: TypedPath })),
		setup: method(Scripts),
		start: method(obj({ privateSession: bool() }), SessionId),
	},
});
