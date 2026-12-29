// Who may send to a session's agent, asked of Pi Roam as the server.
import {
	type CallerKey,
	callerKeyOf,
	type Host,
	type PersonId,
	type PiRoamPrincipal,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { fromRoam } from "../../shared/roam.ts";

/** Whether `person` may send to `session`'s agent, once the answer is `wanted`, or whatever it is. */
export const maySend = (
	host: Pick<Host<PiRoamPrincipal>, "root">,
	session: SessionId,
	person: PersonId,
	wanted?: boolean,
) =>
	fromRoam((call) =>
		host.root(async (root) => {
			const callerKey: CallerKey = callerKeyOf({ kind: "person", person });
			// Held for as long as it is waited for.
			const { answer } = await root.get(SessionAccess, { session, callerKey });
			const sends = (now: typeof answer.value | undefined) => now?.ticks.includes("send") === true;
			const found = await until(
				answer,
				(now) => now !== undefined && (wanted === undefined || sends(now) === wanted),
				root,
			);
			return sends(found);
		}, call),
	);
