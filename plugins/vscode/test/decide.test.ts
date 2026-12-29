import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isMobile, systemOf } from "../browser.ts";
import type { DeviceFacts, System } from "../contract.ts";
import { decide, type Decision, type Evidence, type MachineFacts } from "../decide.ts";
import { factsOf } from "../device-facts.ts";
import { LOCAL, type VsCodeTarget } from "../target.ts";

const facts = (over: Partial<DeviceFacts> = {}): DeviceFacts => ({
	system: "linux",
	wsl: false,
	unattended: false,
	hostname: "gh-megatron",
	...over,
});
const device = (over?: Partial<DeviceFacts>): MachineFacts => ({ kind: "device", facts: facts(over) });
const decided = (over: Partial<Evidence>): Decision =>
	decide({ saved: undefined, machine: device(), pageHost: "127.0.0.1", browser: "linux", ...over });
const ssh = (host: string): VsCodeTarget => ({ kind: "ssh", address: { host } });
const local: Decision = { kind: "open", target: LOCAL };

describe("a target the person saved", () => {
	it("wins over all evidence, for every kind of machine", () => {
		const machines: readonly MachineFacts[] = [
			device(),
			device({ system: "macos" }),
			{ kind: "ssh", address: { host: "elsewhere" } },
			{ kind: "ssh", address: undefined },
			{ kind: "other" },
		];
		for (const machine of machines)
			for (const pageHost of ["localhost", "pi.example.com"])
				for (const saved of [LOCAL, ssh("mine")])
					assert.deepEqual(decided({ saved, machine, pageHost }), { kind: "open", target: saved });
	});
});

describe("This device", () => {
	it("is this computer on a loopback page, both on one system and someone at it", () => {
		for (const pageHost of ["localhost", "127.0.0.1", "127.8.0.1", "[::1]", "pi.localhost"])
			for (const system of ["linux", "macos", "windows"] as const)
				assert.deepEqual(decided({ pageHost, machine: device({ system }), browser: system }), local, pageHost);
	});

	it("is never opened unasked at another host, which is only suggested", () => {
		assert.deepEqual(decided({ pageHost: "gh-megatron.tail.ts.net" }), {
			kind: "ask",
			doubt: "elsewhere",
			leaning: "ssh",
			suggestion: { host: "gh-megatron.tail.ts.net" },
		});
		assert.deepEqual(decided({ pageHost: "[fd7a::1]" }), {
			kind: "ask",
			doubt: "elsewhere",
			leaning: "ssh",
			suggestion: { host: "fd7a::1" },
		});
	});

	it("is another computer when the systems differ, though the page is loopback (a port forward)", () => {
		assert.deepEqual(decided({ browser: "macos" }), {
			kind: "ask",
			doubt: "system",
			leaning: "ssh",
			suggestion: { host: "gh-megatron" },
		});
	});

	it("asks about WSL, which may be on this very computer", () => {
		const machine = device({ wsl: true, unattended: true });
		const from = (browser: System) => {
			const found = decided({ machine, browser });
			return found.kind === "ask" ? found.doubt : found.kind;
		};
		assert.equal(from("windows"), "wsl");
		assert.equal(from("macos"), "system");
	});

	it("asks where a loopback page proves nothing", () => {
		const unsure = (over: Partial<Evidence>) => {
			const found = decided(over);
			assert.ok(found.kind === "ask" && found.doubt === "unsure");
			return found.leaning;
		};
		assert.equal(unsure({ machine: device({ unattended: true }) }), "ssh");
		assert.equal(unsure({ machine: device({ system: "macos", unattended: true }), browser: "macos" }), "ssh");
		assert.equal(unsure({ browser: "other" }), "local");
		assert.equal(unsure({ machine: device({ system: "other" }) }), "local");
		assert.equal(unsure({ machine: { kind: "device", facts: undefined } }), "local");
	});

	it("suggests no host the server didn't tell", () => {
		const found = decided({ machine: device({ hostname: null }), browser: "macos" });
		assert.ok(found.kind === "ask" && found.suggestion === undefined);
	});
});

describe("another machine", () => {
	it("opens at its SSH address", () => {
		const address = { host: "build-box", user: "ci", port: 2222 };
		assert.deepEqual(decided({ machine: { kind: "ssh", address } }), {
			kind: "open",
			target: { kind: "ssh", address },
		});
	});

	it("asks where the person may not see the address, and suggests nothing", () => {
		assert.deepEqual(decided({ machine: { kind: "ssh", address: undefined }, pageHost: "pi.example.com" }), {
			kind: "ask",
			doubt: "hidden",
			leaning: "ssh",
			suggestion: undefined,
		});
	});

	it("asks about an address that means another computer here", () => {
		for (const host of ["localhost", "127.1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "2130706433"]) {
			const address = { host, port: 2222 };
			assert.deepEqual(decided({ machine: { kind: "ssh", address } }), {
				kind: "ask",
				doubt: "relative",
				leaning: "ssh",
				suggestion: address,
			});
		}
	});

	it("never links an address a shell would read", () => {
		assert.equal(decided({ machine: { kind: "ssh", address: { host: "a;reboot" } } }).kind, "ask");
	});

	it("asks for a machine Pi reaches in its own way", () => {
		assert.deepEqual(decided({ machine: { kind: "other" } }), {
			kind: "ask",
			doubt: "unknown",
			leaning: "ssh",
			suggestion: undefined,
		});
	});
});

describe("the server's facts", () => {
	const at = (platform: string, env: Record<string, string> = {}, kernel = "", uses = true) =>
		factsOf({ platform, env, kernel, hostname: "box" }, uses);

	it("name its system, and WSL's", () => {
		assert.equal(at("darwin").system, "macos");
		assert.equal(at("win32").system, "windows");
		assert.equal(at("freebsd").system, "other");
		assert.equal(at("linux", {}, "5.15.153.1-microsoft-standard-WSL2").wsl, true);
		assert.equal(at("linux", {}, "6.8.0-generic").wsl, false);
	});

	it("hint at a computer nobody sits at", () => {
		assert.equal(at("linux").unattended, true);
		assert.equal(at("linux", { DISPLAY: ":0" }).unattended, false);
		assert.equal(at("linux", { WAYLAND_DISPLAY: "wayland-0" }).unattended, false);
		assert.equal(at("linux", { DISPLAY: ":0", SSH_CONNECTION: "1.2.3.4 1 5.6.7.8 22" }).unattended, true);
		assert.equal(at("darwin").unattended, false);
	});

	it("keep the host name from a person who may not use the machine", () => {
		assert.equal(at("linux").hostname, "box");
		assert.equal(at("linux", {}, "", false).hostname, null);
	});
});

describe("the browser's computer", () => {
	const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15";
	const of = (userAgent: string, maxTouchPoints = 0) => ({ userAgent, maxTouchPoints });

	it("is told by its user agent", () => {
		assert.equal(systemOf(of(MAC)), "macos");
		assert.equal(systemOf(of("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")), "windows");
		assert.equal(systemOf(of("Mozilla/5.0 (X11; Linux x86_64)")), "linux");
		assert.equal(systemOf(of("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)")), "other");
	});

	it("may be a phone or a tablet, an iPad that says it is a Mac too", () => {
		assert.equal(isMobile(of(MAC)), false);
		assert.equal(isMobile(of(MAC, 5)), true);
		assert.equal(isMobile(of("Mozilla/5.0 (Linux; Android 15; Pixel 9)", 5)), true);
		assert.equal(isMobile(of("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 10)), false);
	});
});
