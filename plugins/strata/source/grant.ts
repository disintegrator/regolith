// Server-only adapter for the pilot service. Operator files contain no credential.
import { createHash } from "node:crypto";
import { constants, watch } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { epochOf } from "@earendil-works/pi-roam/v1";
import * as Schema from "effect/Schema";
import type { Interval } from "../model.ts";
import { limits } from "./limits.ts";
import { httpsAggregate, validOrigin } from "./transport.ts";

const hex = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/));
const key = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_.:-]{1,96}$/));
const minute = Schema.Int.check(
	Schema.isMultipleOf(limits.stepMs),
	Schema.isBetween({ minimum: 0, maximum: 8640000000000000 }),
);
export const Permit = Schema.Struct({
	nonce: hex,
	person: key,
	board: key,
	home: key,
	hold: key,
	base: Schema.Int.check(Schema.isGreaterThan(0)),
	window: Schema.Struct({ from: minute, to: minute }),
	source: Schema.Literal("https.v1"),
	origin: Schema.String.check(Schema.makeFilter(validOrigin)),
	revision: key,
	operation: Schema.Literal(limits.operation),
	service: Schema.Literal("sample"),
	region: Schema.Literal("all"),
	issuedAt: Schema.Int,
	expiresAt: Schema.Int,
	handle: hex,
});
export type Permit = typeof Permit.Type;
export type Subject = Pick<Permit, "person" | "board" | "home" | "hold" | "base">;
export type Grant = Pick<Permit, "origin" | "revision" | "expiresAt"> & { id: string; window: Interval };
export type WithCredential = <T>(
	permit: Permit,
	signal: AbortSignal,
	use: (token: string, lease: AbortSignal) => Promise<T>,
	path: string,
) => Promise<T>;
export interface Lease {
	signal: AbortSignal;
	check(signal: AbortSignal): Promise<boolean>;
	close(): void;
	read(window: Interval, signal: AbortSignal, beforeDispatch: () => Promise<void>): Promise<number[]>;
}
export interface PilotProvider {
	offer(subject: Subject, signal: AbortSignal): Promise<Grant | null>;
	claim(subject: Subject, grant: Grant, signal: AbortSignal): Promise<Lease>;
	current(subject: Subject, grant: Grant, signal: AbortSignal): Promise<boolean>;
}
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Permit), { onExcessProperty: "error" });
const unavailable = () => new Error("Pilot unavailable.");
function requireValid(ok: boolean): asserts ok {
	if (!ok) throw unavailable();
}

// POSIX, local disk, trusted operator and server UID. Verify all ancestors before opening
// anything; no aliases, links, devices or untrusted writable path components.
export async function directory(path: string) {
	const uid = process.geteuid?.();
	requireValid(
		uid !== undefined && path.startsWith("/") && path !== "/" && resolve(path) === path && path.length <= 4096,
	);
	const chain: string[] = [];
	for (let parent = dirname(path); parent !== "/"; parent = dirname(parent)) chain.push(parent);
	for (const parent of chain.reverse()) {
		const s = await lstat(parent);
		requireValid(
			s.isDirectory() &&
				(s.uid === 0 || s.uid === uid) &&
				((s.mode & 0o022) === 0 || (s.uid === 0 && (s.mode & 0o1000) !== 0)),
		);
	}
	const s = await lstat(path);
	requireValid(s.isDirectory() && s.uid === uid && (s.mode & 0o7777) === 0o700);
}
async function read(path: string) {
	const valid = (s: import("node:fs").BigIntStats) =>
		s.isFile() &&
		s.uid === BigInt(process.geteuid!()) &&
		s.nlink === 1n &&
		(s.mode & 0o7777n) === 0o600n &&
		s.size <= 4096n;
	requireValid(valid(await lstat(path, { bigint: true })));
	const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const bytes = Buffer.alloc(4097);
		const { bytesRead } = await f.read(bytes);
		const s = await f.stat({ bigint: true });
		requireValid(valid(s) && BigInt(bytesRead) === s.size);
		const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, bytesRead));
		return { text: text.endsWith("\n") ? text.slice(0, -1) : text, stamp: `${s.dev}:${s.ino}:${s.ctimeNs}` };
	} finally {
		await f.close();
	}
}

async function inspect(path: string, subject: Subject, signal: AbortSignal, spent?: Grant) {
	signal.throwIfAborted();
	await directory(path);
	const file = await read(join(path, "grant.json"));
	const permit = decode(file.text);
	const { person, board, home, hold, base, window, origin, revision, issuedAt, expiresAt } = permit;
	// Require compact canonical JSON so duplicate properties can't silently win.
	requireValid(
		JSON.stringify(permit) === file.text &&
			person === subject.person &&
			board === subject.board &&
			home === subject.home &&
			hold === subject.hold &&
			base === subject.base &&
			window.to - window.from === limits.buckets * limits.stepMs &&
			expiresAt - issuedAt <= 300000,
	);
	const arm = await read(join(path, "armed"));
	requireValid(arm.text === permit.nonce);
	// Replacing either file, even with identical bytes, invalidates the previous approval.
	const id = createHash("sha256")
		.update(JSON.stringify([file, arm]))
		.digest("hex");
	const marker = join(path, "spent");
	if (spent) {
		requireValid(spent.id === id && (await read(marker)).text === id);
	} else {
		const exists = await lstat(marker).then(
			() => true,
			(error: NodeJS.ErrnoException) => error.code !== "ENOENT",
		);
		requireValid(!exists);
	}
	const now = Date.now();
	requireValid(issuedAt <= now && now < expiresAt && !signal.aborted);
	return {
		permit,
		grant: { id, origin, revision, expiresAt, window: { from: epochOf(window.from), to: epochOf(window.to) } },
	};
}

// One attempt total per installation directory. Never unlink, not even for a failed write,
// cancellation, uncertain broker outcome or failed transport. Persist before contacting the broker.
async function spend(path: string, id: string) {
	const marker = await open(join(path, "spent"), "wx", 0o600);
	try {
		await marker.writeFile(id);
		await marker.sync();
	} finally {
		await marker.close();
	}
	const folder = await open(path, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		await folder.sync();
	} finally {
		await folder.close();
	}
}

export function operator(withCredential: WithCredential, path: string, transport = httpsAggregate): PilotProvider {
	async function current(subject: Subject, grant: Grant, signal: AbortSignal) {
		try {
			await inspect(path, subject, signal, grant);
			return true;
		} catch {
			return false;
		}
	}
	return {
		current,
		async offer(subject, signal) {
			if (!path) return null;
			try {
				return (await inspect(path, subject, signal)).grant;
			} catch {
				return null;
			}
		},
		async claim(subject, grant, signal) {
			const stop = new AbortController();
			const close = () => stop.abort();
			try {
				const snapshot = await inspect(path, subject, signal);
				const { permit } = snapshot;
				requireValid(
					snapshot.grant.id === grant.id &&
						grant.revision === permit.revision &&
						grant.origin === permit.origin &&
						grant.expiresAt === permit.expiresAt &&
						grant.window.from === permit.window.from &&
						grant.window.to === permit.window.to,
				);
				await spend(path, grant.id);
				// A watch catches even transient edits. Poll as well for ancestor changes and lost events.
				watch(path, { signal: stop.signal, persistent: false }, (_, name) => {
					if (name !== "credential.sock") close();
				}).on("error", close);
				const expire = setTimeout(close, permit.expiresAt - Date.now()).unref();
				let timer: NodeJS.Timeout | undefined;
				stop.signal.addEventListener(
					"abort",
					() => {
						clearTimeout(expire);
						clearTimeout(timer);
					},
					{ once: true },
				);
				async function check(call: AbortSignal) {
					const live = AbortSignal.any([call, stop.signal]);
					if (!(await current(subject, snapshot.grant, live))) close();
					return !live.aborted;
				}
				async function monitor() {
					if (await check(stop.signal)) timer = setTimeout(() => void monitor(), 200).unref();
				}
				await monitor();
				requireValid(!stop.signal.aborted && !signal.aborted);
				let used = false;
				return {
					signal: stop.signal,
					close,
					check,
					async read(window, call, beforeDispatch) {
						if (used) throw unavailable();
						used = true;
						try {
							const live = AbortSignal.any([call, stop.signal]);
							requireValid(
								window.from === permit.window.from && window.to === permit.window.to && (await check(live)),
							);
							let borrowed = false;
							const counts = await withCredential(
								permit,
								live,
								async (token, lease) => {
									requireValid(!borrowed);
									borrowed = true;
									const active = AbortSignal.any([live, lease]);
									requireValid(await check(active));
									// Board authority is the last awaited check. Keep the watcher and broker live through it.
									await beforeDispatch();
									requireValid(!active.aborted && Date.now() < permit.expiresAt);
									const result = await transport({ origin: permit.origin, revision: permit.revision, token })(
										snapshot.grant.window,
										active,
									);
									requireValid(await check(active));
									return result;
								},
								path,
							);
							requireValid(await check(live));
							return counts;
						} catch {
							close();
							throw unavailable();
						}
					},
				};
			} catch {
				close();
				throw unavailable();
			}
		},
	};
}
