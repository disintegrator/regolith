// Who may review: a person who may send to the session, since that is what a review ends in, and use the machine, since
// Raven reads its files and runs its programs.
import {
	type Admission,
	type AdmitSelf,
	allow,
	constant,
	deny,
	type PiRoamPrincipal,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { callerKey, callerOfPrincipal, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { placeAccess } from "@earendil-works/pi-roam/v1/server/files";
import { messages } from "./messages.ts";
import type { Where } from "./own.ts";

const REVIEWS: Admission<Record<string, never>> = allow({});
const PEOPLE_ONLY = deny("raven: a review is for people", messages.message("peopleOnly"));
const NO_SEND = deny("raven: a review needs Send on the session", messages.message("noSend"));
const NO_USE = deny("raven: a review needs Use on the machine", messages.message("noUse"));

export function admitReviewer(
	{ session, machine }: Where,
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	const caller = callerOfPrincipal(principal);
	if (caller.kind !== "person") return constant(PEOPLE_ONLY);
	const { answer } = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
	return self.derive([answer, placeAccess({ workspace: session, machine }, caller, self)], ([given, use]) => {
		if (given?.ticks.includes("send") !== true) return NO_SEND;
		return use.kind === "use" ? REVIEWS : NO_USE;
	});
}
