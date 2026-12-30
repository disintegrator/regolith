// A stand-in for the `raven` program: `raven host` as its protocol says, with one child in its process group as the
// real one has language servers. Both hold a connection to the test (`programs.ts`) for as long as they live, however
// they end, and the host tells there what it is asked.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";

type Request = { readonly id: number; readonly method: string; readonly input: Record<string, unknown> };

const [role = ""] = process.argv.slice(2);
const test = connect(process.env["RAVEN_STAND_IN"]!);
const tell = (event: object) => test.write(`${JSON.stringify(event)}\n`);
const group = Number(execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }));
tell({ role, pid: process.pid, parent: process.ppid, group, cwd: process.cwd(), argv: process.argv.slice(2) });

if (role === "server") {
	// As a language server that hangs: only the end of its process group ends it.
	process.stdin.resume();
	for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => {});
} else host();

function host() {
	spawn(process.execPath, [import.meta.filename, "server"], { stdio: "ignore" });
	/** Told to hang: neither the end of its input nor a polite signal ends it. */
	let hangs = false;
	const end = () => {
		// It leaves its server behind, as a launcher's grandchild may be: that one is the machine's to end.
		if (!hangs) process.exit(0);
	};
	process.on("SIGTERM", end);
	createInterface({ input: test }).on("line", () => {
		hangs = true;
		tell({ hangs });
	});
	createInterface({ input: process.stdin })
		.on("line", (line) => {
			// Written by the plugin under test, as the protocol says.
			const { id, method, input } = JSON.parse(line) as Request;
			tell({ method, input });
			const result = answer(method, input);
			process.stdout.write(
				`${JSON.stringify(result === undefined ? { id, error: `no method ${method}` } : { id, result })}\n`,
			);
		})
		.on("close", end);
}

/** The name of the change: what the file `revision` in the folder says. */
function revision(): string {
	return existsSync("revision") ? readFileSync("revision", "utf8") : "first";
}

function answer(method: string, input: Request["input"]): unknown {
	switch (method) {
		case "hello":
			return { version: 1 };
		case "frame":
			return { html: readFileSync(join(import.meta.dirname, "frame.html"), "utf8") };
		case "open":
			return {
				id: "change-1",
				key: revision(),
				title: "A stand-in review",
				baseRef: "main",
				head: "abc",
				worktree: true,
				total: { files: 0, additions: 0, deletions: 0 },
			};
		case "rpc":
			return {};
		case "describe":
			return {
				base: "main",
				head: "abc",
				files: [],
				inquiries: [],
				focus: { folds: 0, view: "diff", by: "settings" },
			};
		case "prepare":
			return { ticket: "ticket-1", text: "Rename the flag in a.ts, please." };
		case "ack":
			return { delivered: true, closed: false, sent: 1, ticket: input["ticket"] };
		default:
			return undefined;
	}
}
