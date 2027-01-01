// One per store lifetime. The synthetic recipe has no caller-specific data or credentials. Within a board its
// answer can therefore be shared by admitted readers. A version can only be saved by someone who read it.
import { createHash } from "node:crypto";
import { epochOf, uuidv7 } from "@earendil-works/pi-roam/v1";
import { refusal } from "../../shared/roam.ts";
import { checkout } from "./checkout.ts";
import { messages } from "./messages.ts";
import type { Capture, Definition } from "./model.ts";
import { validateFrames, validatePublication } from "./planner.ts";

export interface Plan {
	board: string;
	actor: string;
	base: number;
	revision: number;
	definition: Definition;
	original?: string;
}
interface Entry {
	board: string;
	base: number;
	original?: string;
	readers: Set<string>;
	snapshot: Capture;
	bytes: number;
}
interface Flight {
	board: string;
	readers: (AbortSignal | undefined)[];
	answer: Promise<Entry>;
}
const TTL = 5 * 60_000;
const MAX_BYTES = 16 * 1024 * 1024;
function busy(): never {
	throw refusal("strata: preview limit", { message: messages.message("busy") }).cause;
}
function invalid(reason: string): never {
	throw refusal(`strata: ${reason}`, { message: messages.message("invalidBoard") }).cause;
}

/** The only executable source boundary. No runtime tool, identity or connection is accepted. */
export function execute(definition: Definition, late: boolean) {
	if (definition.binding?.source !== "synthetic") return invalid("Expected a synthetic binding.");
	const problem = validatePublication({ definition });
	if (problem !== undefined) return invalid(problem);
	const frames = checkout(definition, late);
	const bad = validateFrames(definition, frames);
	if (bad !== undefined) return invalid(bad);
	return frames;
}

export class Previews {
	readonly #entries = new Map<string, Entry>();
	readonly #pending = new Map<string, Flight>();
	// Per-board start times in a short sliding window. A host-wide ceiling also bounds this bookkeeping.
	readonly #starts: { board: string; at: number }[] = [];
	#bytes = 0;
	#calls = 0;
	#hits = 0;
	#joins = 0;
	#peak = 0;
	stats() {
		return {
			calls: this.#calls,
			active: this.#pending.size,
			peak: this.#peak,
			hits: this.#hits,
			joins: this.#joins,
			bytes: this.#bytes,
			entries: this.#entries.size,
		};
	}
	#drop(key: string, entry: Entry) {
		this.#entries.delete(key);
		this.#bytes -= entry.bytes;
	}
	#expire(now: number) {
		for (const [key, entry] of this.#entries) if (entry.snapshot.createdAt + TTL <= now) this.#drop(key, entry);
	}
	clear(board: string) {
		for (const [key, entry] of this.#entries) if (entry.board === board) this.#drop(key, entry);
		for (const [key, flight] of this.#pending) if (flight.board === board) this.#pending.delete(key);
	}
	lookup(board: string, actor: string, id: string, now: number) {
		this.#expire(now);
		for (const entry of this.#entries.values())
			if (entry.board === board && entry.snapshot.id === id && entry.readers.has(actor)) return entry;
		return undefined;
	}
	async read(plan: Plan, now: number, signal?: AbortSignal): Promise<Capture> {
		signal?.throwIfAborted();
		this.#expire(now);
		const { board, actor, base, revision, definition, original } = plan;
		// Include the complete resolved definition: binding, step, variables, absolute window and layout.
		const key = createHash("sha256")
			.update(JSON.stringify([board, base, revision, definition, original]))
			.digest("hex");
		let entry = this.#entries.get(key);
		if (entry) this.#hits++;
		else {
			let flight = this.#pending.get(key);
			if (flight) {
				if (flight.readers.length >= 128) return busy();
				this.#joins++;
				flight.readers.push(signal);
			} else {
				while (this.#starts.length && this.#starts[0]!.at + 10_000 <= now) this.#starts.shift();
				if (
					this.#pending.size >= 8 ||
					this.#starts.length >= 512 ||
					this.#starts.filter((s) => s.board === board).length >= 64
				)
					return busy();
				this.#starts.push({ board, at: now });
				// The local source is synchronous. Defer to allow identical callers to join; a departing reader never
				// cancels another reader's answer, and a batch abandoned before dispatch runs no source at all.
				const readers = [signal];
				const answer = Promise.resolve()
					.then(() => {
						if (this.#pending.get(key) !== flight || readers.every((s) => s?.aborted))
							throw new DOMException("Preview cancelled", "AbortError");
						this.#calls++;
						const frames = execute(definition, original !== undefined);
						const snapshot = { id: uuidv7(), revision, definition, frames, createdAt: epochOf(now) };
						const bytes = Buffer.byteLength(JSON.stringify(snapshot));
						if (bytes > MAX_BYTES) return busy();
						while (this.#entries.size >= 256 || this.#bytes + bytes > MAX_BYTES) {
							const [old, value] = this.#entries.entries().next().value!;
							this.#drop(old, value);
						}
						const result = { board, base, original, snapshot, bytes, readers: new Set<string>() };
						this.#entries.set(key, result);
						this.#bytes += bytes;
						return result;
					})
					.finally(() => {
						if (this.#pending.get(key) === flight) this.#pending.delete(key);
					});
				flight = { board, readers, answer };
				this.#pending.set(key, flight);
				this.#peak = Math.max(this.#peak, this.#pending.size);
			}
			entry = await flight.answer;
		}
		signal?.throwIfAborted();
		if (entry.readers.size >= 128 && !entry.readers.has(actor)) return busy();
		entry.readers.add(actor);
		return entry.snapshot;
	}
}
