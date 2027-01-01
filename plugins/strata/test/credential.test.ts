import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { withCredential } from "../source/credential.ts";
import type { Permit } from "../source/grant.ts";
import { broker } from "./credential-fixture.ts";

function permit(): Permit {
	const issuedAt = Date.now();
	return {
		nonce: "a".repeat(32),
		person: "alice",
		board: "board",
		home: "home",
		hold: "hold",
		base: 1,
		window: { from: 0, to: 900000 },
		source: "https.v1",
		origin: "https://example.invalid",
		revision: "v1",
		operation: "event-count.v1",
		service: "sample",
		region: "all",
		issuedAt,
		expiresAt: issuedAt + 60_000,
		handle: "b".repeat(32),
	};
}
const sentinel = "Test-only._~+/==";
const safe = { message: "Pilot unavailable." };
const signal = new AbortController().signal;
async function folder(t: TestContext) {
	const path = await mkdtemp("/tmp/strata-test-");
	t.after(() => rm(path, { force: true, recursive: true }));
	return path;
}
async function listen(t: TestContext, respond: (socket: Socket) => void) {
	const path = await folder(t);
	const file = join(path, "credential.sock");
	const requests: string[] = [];
	const server = createServer((socket) => {
		socket.on("error", () => socket.destroy());
		let request = "";
		socket.on("data", (data: Buffer) => {
			request += data.toString();
			if (request.endsWith("\n")) {
				requests.push(request);
				respond(socket);
			}
		});
	});
	server.listen(file);
	await once(server, "listening", { signal: AbortSignal.timeout(1000) });
	t.after(() => {
		server.close();
	});
	await chmod(file, 0o600);
	return { path, file, requests };
}

describe("one-use credential lease", { skip: process.platform !== "linux" }, () => {
	it("uses the Linux helper with the actual client PID and exact permit", async (t) => {
		const path = await folder(t);
		const grant = permit();
		await writeFile(join(path, "grant.json"), JSON.stringify(grant), { mode: 0o600 });
		await broker(t, path, sentinel);
		const ok = await withCredential(
			grant,
			signal,
			async (token, lease) => token === sentinel && !lease.aborted,
			path,
		);
		assert.equal(ok, true);
		await assert.rejects(
			withCredential(grant, signal, async () => true, path),
			safe,
		);
	});
	it("gets no credential for a different permit even with the right client PID", async (t) => {
		const path = await folder(t);
		const grant = permit();
		await writeFile(join(path, "grant.json"), JSON.stringify(grant), { mode: 0o600 });
		await broker(t, path, sentinel);
		let calls = 0;
		await assert.rejects(
			withCredential({ ...grant, hold: "another" }, signal, async () => ++calls, path),
			safe,
		);
		assert.equal(calls, 0);
	});
	it("sends one compact permit and closes after one callback, accepting a split maximum-length line", async (t) => {
		const grant = permit();
		let closed: Promise<unknown> | undefined;
		const { path, requests } = await listen(t, (socket) => {
			closed = once(socket, "end", { signal: AbortSignal.timeout(1000) });
			socket.write("a".repeat(4096), () => {
				socket.write("\n");
			});
		});
		const lease = await withCredential(
			grant,
			signal,
			async (token, active) => {
				assert.equal(token.length, 4096);
				assert.equal(active.aborted, false);
				return active;
			},
			path,
		);
		assert.equal(lease.aborted, true);
		assert.ok(closed);
		await closed;
		assert.deepEqual(requests, [`${JSON.stringify(grant)}\n`]);
	});
	it("never connects through an alias, unsafe socket, invalid directory, expired or oversized permit", async (t) => {
		const { path, file, requests } = await listen(t, (socket) => {
			socket.end(`${sentinel}\n`);
		});
		const refused = (p: string, grant = permit(), parent = signal) =>
			assert.rejects(
				withCredential(grant, parent, async () => 1, p),
				safe,
			);
		await refused(path, { ...permit(), person: "é".repeat(4096) });
		await refused(path, { ...permit(), expiresAt: Date.now() });
		await refused(path, permit(), AbortSignal.abort(sentinel));
		await chmod(file, 0o660);
		await refused(path);
		await chmod(file, 0o600);
		const alias = await folder(t);
		await symlink(file, join(alias, "credential.sock"));
		await refused(alias);
		await chmod(path, 0o750);
		await refused(path);
		assert.deepEqual(requests, []);
	});
	it("does not expose the connection to a network tracer", async (t) => {
		const { path } = await listen(t, (socket) => {
			socket.write(`${sentinel}\n`);
		});
		const tracer = channel("net.client.socket");
		let connections = 0;
		const count = () => {
			connections++;
		};
		tracer.subscribe(count);
		try {
			await assert.rejects(
				withCredential(permit(), signal, async () => 1, path),
				safe,
			);
		} finally {
			tracer.unsubscribe(count);
		}
		assert.equal(connections, 0);
	});
	it("refuses incomplete, oversized, non-ASCII, invalid and multi-line responses without using them", async (t) => {
		let calls = 0;
		const lines = [
			"",
			"abc",
			"\n",
			"a\r\n",
			"a=b\n",
			"=\n",
			"a b\n",
			"a\nb\n",
			"a".repeat(4097) + "\n",
			Buffer.from([0xc1, 10]),
		];
		const { path, requests } = await listen(t, (socket) => {
			socket.end(lines[requests.length - 1]);
		});
		for (const _ of lines)
			await assert.rejects(
				withCredential(permit(), signal, async () => ++calls, path),
				safe,
			);
		assert.equal(calls, 0);
		assert.equal(requests.length, lines.length);
	});
	for (const event of ["EOF", "parent abort", "extra bytes"]) {
		it(`revokes a pending callback on ${event} even if the callback doesn't settle`, async (t) => {
			const parent = new AbortController();
			let peer: Socket;
			const { path } = await listen(t, (socket) => {
				peer = socket;
				socket.write(`${sentinel}\n`);
			});
			let active: AbortSignal | undefined;
			await assert.rejects(
				withCredential(
					permit(),
					parent.signal,
					async (_, lease) => {
						active = lease;
						if (event === "EOF") peer.end();
						else if (event === "parent abort") parent.abort(sentinel);
						else peer.write("x");
						return new Promise<never>(() => {});
					},
					path,
				),
				safe,
			);
			assert.ok(active?.aborted);
			assert.notEqual(active.reason, sentinel);
		});
	}
	it("bounds a stalled response by the permit expiry", async (t) => {
		const { path } = await listen(t, () => {});
		await assert.rejects(
			withCredential({ ...permit(), expiresAt: Date.now() + 50 }, signal, async () => 1, path),
			safe,
		);
	});
	it("discards callback errors including their cause", async (t) => {
		const { path } = await listen(t, (socket) => {
			socket.write(`${sentinel}\n`);
		});
		let called = false;
		await assert.rejects(
			withCredential(
				permit(),
				signal,
				async (token) => {
					called = true;
					throw new Error(token, { cause: token });
				},
				path,
			),
			(error: Error) =>
				error.message === safe.message && !("cause" in error) && !String(error.stack).includes(sentinel),
		);
		assert.equal(called, true);
	});
});
