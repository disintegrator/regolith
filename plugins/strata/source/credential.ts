// Server only. The operator's one response and the lifetime of that connection form a single lease.
import { hasSubscribers } from "node:diagnostics_channel";
import { lstat } from "node:fs/promises";
import { Socket } from "node:net";
import { join } from "node:path";
import { debuglog } from "node:util";
import * as Schema from "effect/Schema";
import { directory, type WithCredential } from "./grant.ts";
import { limits } from "./limits.ts";

const bearer = Schema.is(Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._~+/-]+=*$/)));
const unavailable = () => new Error("Pilot unavailable.");

async function endpoint(path: string) {
	// Stream debugging can print the received bytes. Never connect in that mode.
	if (process.platform !== "linux" || debuglog("stream").enabled || debuglog("net").enabled) throw unavailable();
	await directory(path);
	const file = join(path, "credential.sock");
	// Linux sun_path, including the final NUL. Do not allow truncation or aliasing.
	if (Buffer.byteLength(file) >= 108 || !file.isWellFormed()) throw unavailable();
	const stat = await lstat(file);
	if (!stat.isSocket() || stat.uid !== process.geteuid?.() || (stat.mode & 0o7777) !== 0o600 || stat.nlink !== 1)
		throw unavailable();
	return file;
}

export const withCredential: WithCredential = async (permit, signal, consume, path) => {
	const duration = Math.min(limits.timeoutMs, permit.expiresAt - Date.now());
	if (signal.aborted || !(duration > 0)) throw unavailable();
	const deadline = performance.now() + duration;
	const lease = new AbortController();
	const socket = new Socket();
	const line = Buffer.alloc(4096);
	const lost = Promise.withResolvers<never>();
	const revoke = () => {
		if (lease.signal.aborted) return;
		lost.reject(unavailable());
		lease.abort();
	};
	const check = () => {
		if (lease.signal.aborted || performance.now() >= deadline || Date.now() >= permit.expiresAt) throw unavailable();
	};
	const timer = setTimeout(revoke, duration);
	signal.addEventListener("abort", revoke, { once: true });
	async function exchange() {
		const request = JSON.stringify(permit);
		if (Buffer.byteLength(request) > 8192) throw unavailable();
		const file = await endpoint(path);
		check();
		const reply = Promise.withResolvers<string>();
		let size = 0,
			received = false;
		socket.once("end", revoke).once("close", revoke).on("error", revoke);
		socket.on("data", (chunk: Buffer) => {
			try {
				check();
				const lf = chunk.indexOf(10);
				const n = lf < 0 ? chunk.length : lf;
				if (received || size + n > line.length || (lf >= 0 && lf !== chunk.length - 1)) return revoke();
				chunk.copy(line, size, 0, n);
				size += n;
				if (lf < 0) return;
				// Latin-1 rejects high bytes through the grammar; ASCII decoding would discard their high bit.
				const token = line.toString("latin1", 0, size);
				line.fill(0);
				if (!bearer(token)) return revoke();
				received = true;
				reply.resolve(token);
			} catch {
				revoke();
			} finally {
				chunk.fill(0);
			}
		});
		// Node publishes the socket itself at connect, before the first reply.
		if (hasSubscribers("net.client.socket")) throw unavailable();
		socket.connect(file, () => {
			try {
				check();
				socket.write(`${request}\n`);
			} catch {
				revoke();
			}
		});
		const token = await Promise.race([reply.promise, lost.promise]);
		check();
		const value = await consume(token, lease.signal);
		check();
		return value;
	}
	try {
		return await Promise.race([exchange(), lost.promise]);
	} catch {
		// Neither a broker diagnostic nor a callback error (including its cause) may cross this boundary.
		throw unavailable();
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", revoke);
		lease.abort();
		socket.destroy();
		line.fill(0);
	}
};
