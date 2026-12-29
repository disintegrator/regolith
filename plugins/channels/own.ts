// What the plugin's worker tells its server of a session, and where it tells it.
import {
	arr,
	bool,
	EpochMs,
	int,
	method,
	nullable,
	obj,
	opt,
	Server,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { channelsPlugin } from "./plugin.ts";

/** A session as only its worker sees it: whether a task can run, the next wake, the requests open to people. */
const FACTS = {
	active: bool(),
	wakeAt: nullable(EpochMs),
	open: arr(obj({ request: str(), type: str() })),
	/** When the worker saw it. */
	at: EpochMs,
};
export const WorkerFacts = obj({
	...FACTS,
	/** Whether a task ran since the worker told last, or since it started. */
	worked: bool(),
});
export type WorkerFacts = Static<typeof WorkerFacts>;

/** The last facts told, by which run of the worker (`incarnation`), and how many were. */
export const ToldFacts = obj({ ...FACTS, incarnation: str(), told: int() });
export type ToldFacts = Static<typeof ToldFacts>;

/**
 * A session's facts on the server. Its own worker holds this and tells; the server's code reads `facts`, the last ones
 * told, which stay while no worker runs (null: none yet). `followed`: whether a channel started the session, else its
 * worker tells nothing. Never the other way round: a server that held an object of the worker's would keep it awake.
 */
export const SessionFacts = channelsPlugin.remote("session-facts", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { followed: bool(), facts: nullable(ToldFacts) },
	methods: {
		tell: method(WorkerFacts),
		/** The buttons for the next answer, in place of those offered before. The run is the session's, or it is refused. */
		offer: method(obj({ buttons: arr(obj({ label: str(), text: str(), handle: opt(str()) }), { max: 20 }) })),
		/** What goes on when its work settles; "" for nothing. */
		declare: method(obj({ running: str(), waitingFor: str() })),
	},
});
