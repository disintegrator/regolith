import { bool, CallerKey, method, nullable, obj, SessionId, str, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ProjectKey, Scripts, Settings } from "./contract.ts";
import { worktreesPlugin } from "./plugin.ts";

const project = { workspace: str<WorkspaceId>(), machine: str<MachineId>() };
const scripts = { setup: str(), teardown: str() };
const checkout = { repository: str(), folder: str(), branch: str(), marker: str() };
export const Projects = worktreesPlugin.table("projects", {
	version: 1,
	columns: { ...project, ...scripts },
	key: ["workspace", "machine"],
});
export const Sessions = worktreesPlugin.table("sessions", {
	version: 1,
	columns: {
		session: SessionId,
		...project,
		...checkout,
		...scripts,
		caller: str<CallerKey>(),
		failed: bool(),
		tornDown: bool(),
	},
	key: ["session"],
	indexes: { by_project: ["workspace", "machine", "session"] },
});
export const Store = worktreesPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		read: method(obj(ProjectKey), Settings),
		save: method(obj({ ...ProjectKey, scripts: Scripts })),
		track: method(obj({ session: SessionId, ...ProjectKey, ...checkout, caller: CallerKey, scripts: Scripts })),
		clean: method(obj({ session: SessionId, retry: nullable(obj(ProjectKey)) })),
	},
});
