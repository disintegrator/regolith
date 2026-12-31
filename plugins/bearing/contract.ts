// The page asks the server for a reading. Only the server can ask a session's worker to inspect its checkout.
import {
	arr,
	bool,
	int,
	method,
	obj,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	TypedPath,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { bearingPlugin } from "./plugin.ts";
const WHERE = { session: SessionId, conversation: ConversationKey, machine: MachineId, folder: TypedPath };
export const Where = obj(WHERE);
export type Where = Static<typeof Where>;
export const Pull = obj({ url: str(), title: str(), state: str(), branch: str(), active: bool(), current: bool() });
export type Pull = Static<typeof Pull>;
export const Snapshot = obj({
	/** Age of the GitHub reading, independent of the more frequent Git checks. */
	ageMs: int({ min: 0 }),
	root: str(),
	main: str(),
	branch: str(),
	revision: str(),
	repository: str(),
	unavailable: bool(),
	stack: bool(),
	pulls: arr(Pull),
});
export type Snapshot = Static<typeof Snapshot>;
export const Bearing = bearingPlugin.remote("bearing", {
	version: 2,
	params: WHERE,
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { read: method(obj({ force: opt(bool()) }), Snapshot) },
});
export const Probe = bearingPlugin.remote("probe", {
	version: 2,
	params: WHERE,
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { inspect: method(obj({ history: arr(Pull), force: opt(bool()) }), Snapshot) },
});
