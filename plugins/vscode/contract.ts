// What the plugin's page asks its server: what tells whether This device, the machine Pi Roam runs on, is the computer
// the browser runs on. Only the server can say it, and only as hints: the decision is the page's (`decide.ts`).
import { bool, nullable, obj, oneOf, Server, type Static, str, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { vscodePlugin } from "./plugin.ts";

/** An operating system, as both the server and a browser can name it. */
export const System = oneOf("windows", "macos", "linux", "other");
export type System = Static<typeof System>;

/**
 * This device as its own server sees it: its system; whether it runs inside WSL (then a browser on Windows may still be
 * on the same computer); whether something hints that nobody sits at it (no display on Linux, a server started over
 * SSH); and its host name, `null` for a person who may not use the machine there.
 */
export const DeviceFacts = obj({
	system: System,
	wsl: bool(),
	unattended: bool(),
	hostname: nullable(str({ max: 255 })),
});
export type DeviceFacts = Static<typeof DeviceFacts>;

/** `DeviceFacts` for a person who sees This device in `workspace`. */
export const Device = vscodePlugin.remote("device", {
	version: 1,
	params: { workspace: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({ uses: bool() }),
	state: { facts: DeviceFacts },
});
