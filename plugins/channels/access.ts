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
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { fromRoam } from "../../shared/roam.ts";
import { ACCESS_MS } from "./pace.ts";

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

/** `maySend`, no answer in time counting as no. */
export const mayInTime = (host: Pick<Host<PiRoamPrincipal>, "root">, session: SessionId, person: PersonId) =>
	maySend(host, session, person).pipe(Effect.timeoutOption(ACCESS_MS), Effect.map(Option.getOrElse(() => false)));
