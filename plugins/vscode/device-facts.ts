// This device's facts out of what the server's process knows. Pure.
import type { DeviceFacts, System } from "./contract.ts";

export type ServerProcess = {
	readonly platform: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	/** The kernel's release on Linux. */
	readonly kernel: string;
	readonly hostname: string;
};

const SYSTEMS: Readonly<Record<string, System>> = { win32: "windows", darwin: "macos", linux: "linux" };

/** The facts for a person who may use This device (`uses`), or only sees it. */
export function factsOf({ platform, env, kernel, hostname }: ServerProcess, uses: boolean): DeviceFacts {
	const system = SYSTEMS[platform] ?? "other";
	const display = isSet(env["DISPLAY"]) || isSet(env["WAYLAND_DISPLAY"]);
	return {
		system,
		wsl: system === "linux" && /microsoft/i.test(kernel),
		unattended: (system === "linux" && !display) || isSet(env["SSH_CONNECTION"]),
		hostname: uses && hostname !== "" ? hostname.slice(0, 255) : null,
	};
}

function isSet(value: string | undefined): boolean {
	return value !== undefined && value !== "";
}
