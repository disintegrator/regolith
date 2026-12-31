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

/** What the file `name` in the folder says: `revision` names the change, `ui` the version of the page. */
function said(name: "revision" | "ui"): string {
	return existsSync(name) ? readFileSync(name, "utf8") : "first";
}

/** Bigger than all that is around it, as Raven's own page is with its WebAssembly. */
const WEIGHT = `<!-- ${"raven ".repeat(50_000)} -->`;

function page(): string {
	return readFileSync(join(import.meta.dirname, "frame.html"), "utf8").replace("THE UI", said("ui")) + WEIGHT;
}

function answer(method: string, input: Request["input"]): unknown {
	switch (method) {
		case "hello":
			return { version: 1 };
		case "frame":
			return { html: page() };
		case "open":
			return {
				id: "change-1",
				key: said("revision"),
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
		case "reply_to_comments":
		case "reply":
			return { replied: (input["replies"] as unknown[]).length };
		case "prepare":
			return { ticket: "ticket-1", text: "Rename the flag in a.ts, please." };
		case "ack":
			return { delivered: true, closed: false, sent: 1, ticket: input["ticket"] };
		default:
			return undefined;
	}
}
