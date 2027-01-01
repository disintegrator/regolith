// Linux integration fixture: exercise the shipped socket and peer checks, not the foreground prompt.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../scripts/strata-pilot.py", import.meta.url));
const run = `
import os, runpy, sys
helper = runpy.run_path(sys.argv[1])
helper['enter'](sys.argv[2])
pid = int(sys.argv[3])
helper['serve'](pid, os.pidfd_open(pid), helper['grant'](), sys.stdin.read())
`;

/** Call only with a synthetic token and an isolated test directory containing a synthetic grant. */
export async function broker(t: TestContext, path: string, token: string): Promise<void> {
	const child = spawn("python3", ["-I", "-S", "-B", "-c", run, script, path, String(process.pid)], {
		timeout: 5000,
		env: {},
	});
	const ready = Promise.withResolvers<void>();
	child.once("error", () => ready.reject(new Error("Cannot start pilot fixture")));
	child.stdin.once("error", () => ready.reject(new Error("Cannot supply pilot fixture")));
	child.once("close", () => ready.reject(new Error("Pilot fixture exited before readiness")));
	t.after(async () => {
		if (child.exitCode === null && child.signalCode === null) {
			const closed = once(child, "close", { signal: AbortSignal.timeout(1000) });
			child.kill();
			await closed;
		}
	});
	createInterface({ input: child.stderr }).once("line", (line) => {
		if (line === "Ready.") ready.resolve();
		else ready.reject(new Error("Pilot fixture failed"));
	});
	child.stdin.end(token);
	await ready.promise;
}
