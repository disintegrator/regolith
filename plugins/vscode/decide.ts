// Whether a machine's files are on the computer the browser runs on, and how VS Code there reaches them if not. "Local"
// is always about that computer, never about the one Pi runs on. Pure: everything it goes by is an argument.
import type { SshAddress } from "@earendil-works/pi-roam/v1/ssh";
import type { DeviceFacts, System } from "./contract.ts";
import { isLoopbackHost, isSafeAddress, LOCAL, type VsCodeTarget } from "./target.ts";

/** A machine, by what is known of how to reach it. */
export type MachineFacts =
	/** The machine Pi Roam runs on; `facts` where the server gave them. */
	| { readonly kind: "device"; readonly facts: DeviceFacts | undefined }
	/** An SSH host; `address` only for a person whom its Edit tick gives it. */
	| { readonly kind: "ssh"; readonly address: SshAddress | undefined }
	/** Any other, which Pi reaches in a way VS Code can't. */
	| { readonly kind: "other" };

export type Evidence = {
	/** What the person chose for this machine in this browser. */
	readonly saved: VsCodeTarget | undefined;
	readonly machine: MachineFacts;
	/** The host name in the page's address. */
	readonly pageHost: string;
	/** The system the browser runs on. */
	readonly browser: System;
};

/** Why the person is asked: the dialog says it. */
export type Doubt =
	/** The page came from another host than this computer. */
	| "elsewhere"
	/** Pi's server runs on another system than the browser. */
	| "system"
	/** Pi's server runs in WSL, perhaps on this very computer. */
	| "wsl"
	/** Nothing settles it: the page's address is this computer's, but an SSH port forward looks the same. */
	| "unsure"
	/** An SSH host whose address the person may not see. */
	| "hidden"
	/** An SSH host whose address means another computer when read on this one. */
	| "relative"
	/** A machine without a known SSH address. */
	| "unknown";

export type Decision =
	| { readonly kind: "open"; readonly target: VsCodeTarget }
	| {
			readonly kind: "ask";
			readonly doubt: Doubt;
			/** The likelier answer, chosen in the dialog at first. */
			readonly leaning: VsCodeTarget["kind"];
			/** An address to start from; never opened before the person confirmed it. */
			readonly suggestion: SshAddress | undefined;
	  };

export function decide({ saved, machine, pageHost, browser }: Evidence): Decision {
	if (saved !== undefined) return { kind: "open", target: saved };
	switch (machine.kind) {
		case "ssh":
			return decideSsh(machine.address);
		case "other":
			return { kind: "ask", doubt: "unknown", leaning: "ssh", suggestion: undefined };
		case "device":
			return decideDevice(machine.facts, pageHost, browser);
	}
}

function decideSsh(address: SshAddress | undefined): Decision {
	if (address === undefined) return { kind: "ask", doubt: "hidden", leaning: "ssh", suggestion: undefined };
	if (!isSafeAddress(address)) return { kind: "ask", doubt: "unknown", leaning: "ssh", suggestion: undefined };
	// `localhost` there is Pi's own computer: right on this one only if Pi runs here.
	if (isLoopbackHost(address.host)) return { kind: "ask", doubt: "relative", leaning: "ssh", suggestion: address };
	return { kind: "open", target: { kind: "ssh", address } };
}

function decideDevice(facts: DeviceFacts | undefined, pageHost: string, browser: System): Decision {
	const own = facts?.hostname ?? undefined;
	const suggestion = suggested(isLoopbackHost(pageHost) ? own : pageHost);
	// A host name that serves Pi may be a proxy's or a relay's, so it is only ever suggested.
	if (!isLoopbackHost(pageHost)) return { kind: "ask", doubt: "elsewhere", leaning: "ssh", suggestion };
	if (facts === undefined) return { kind: "ask", doubt: "unsure", leaning: "local", suggestion };
	const known = facts.system !== "other" && browser !== "other";
	if (known && facts.system !== browser)
		return {
			kind: "ask",
			doubt: facts.wsl && browser === "windows" ? "wsl" : "system",
			leaning: "ssh",
			suggestion,
		};
	if (!known || facts.unattended)
		return { kind: "ask", doubt: "unsure", leaning: facts.unattended ? "ssh" : "local", suggestion };
	return { kind: "open", target: LOCAL };
}

function suggested(host: string | undefined): SshAddress | undefined {
	if (host === undefined) return undefined;
	const address = { host: host.replace(/^\[|\]$/g, "") };
	return isSafeAddress(address) ? address : undefined;
}
