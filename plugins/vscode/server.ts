// roam-test: keeps no state
// This device's facts, for the page's decision (`decide.ts`). An SSH host's address never passes through here: the page
// reads it from the host itself, whose Edit tick gives it.
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import {
	type Admission,
	type AdmitSelf,
	allow,
	constant,
	defineFacet,
	deny,
	type PiRoamPrincipal,
	type Watchable,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { callerOfPrincipal, givesTo } from "@earendil-works/pi-roam/v1/server";
import { Device } from "./contract.ts";
import { factsOf } from "./device-facts.ts";

export default defineFacet((host) => {
	host.serve(
		Device,
		(_params, _principal, { uses }) => ({
			facts: constant(
				factsOf({ platform: process.platform, env: process.env, kernel: kernel(), hostname: hostname() }, uses),
			),
		}),
		{ admit },
	);
});

/** Linux's own words for its kernel, which name Microsoft in WSL; "" elsewhere. */
function kernel(): string {
	if (process.platform !== "linux") return "";
	try {
		return readFileSync("/proc/sys/kernel/osrelease", "utf8");
	} catch {
		return "";
	}
}

const NOT_SEEN: Admission<never> = deny("vscode: This device isn't seen here");
const SEEN = allow({ uses: false });
const USED = allow({ uses: true });

/** A person who sees This device in the workspace; with Use, they get its host name too. Live, as the ticks are. */
function admit(
	{ workspace }: { readonly workspace: WorkspaceId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<{ uses: boolean }>> {
	const answers = givesTo(self, workspace, callerOfPrincipal(principal));
	return self.derive([answers], ([given]) => {
		if (principal.kind !== "person") return NOT_SEEN;
		const device = Object.values(given).find((answer) => answer.kind === ThisDevice.name);
		if (device?.ticks.includes("use") === true) return USED;
		return device?.ticks.includes("read") === true ? SEEN : NOT_SEEN;
	});
}
