import type { LogRow, Span } from "./model.ts";

function windowStart(count: number, limit: number, index: number, offset?: number) {
	if (!Number.isSafeInteger(limit) || limit < 1 || (offset !== undefined && !Number.isSafeInteger(offset)))
		throw new RangeError("Expected a positive page size and integer offset");
	if (offset !== undefined && offset < count) return Math.max(0, offset);
	return Math.max(0, Math.min(count - limit, index - Math.floor(limit / 2)));
}

/** A selection near the end of a capture must not mount all preceding rows. */
export function logWindow(rows: readonly LogRow[], limit: number, picked: readonly string[], offset?: number) {
	const index = picked.length ? rows.findIndex((row) => row.id === picked.at(-1)) : -1;
	const start = windowStart(rows.length, limit, index, offset);
	return { start, rows: rows.slice(start, start + limit) };
}

const folded = (text: string) => text.normalize("NFC").toLowerCase();

/** One immutable capture. Parents precede children, but branches can overlap in time.
 * Keep chronological order and iterative traversal, even for a single very deep span chain. */
export class TraceIndex {
	readonly #spans: readonly Span[];
	readonly #byId = new Map<string, number>();
	readonly #parents: Int32Array;
	readonly #depth: Int32Array;
	readonly #hasChildren: Uint8Array;
	readonly #terms: string[] = [];

	constructor(spans: readonly Span[]) {
		this.#spans = spans;
		this.#parents = new Int32Array(spans.length).fill(-1);
		this.#depth = new Int32Array(spans.length);
		this.#hasChildren = new Uint8Array(spans.length);
		for (const [i, span] of spans.entries()) {
			if (this.#byId.has(span.id)) throw new RangeError("Duplicate span");
			if (span.parent !== undefined) {
				const parent = this.#byId.get(span.parent);
				if (parent === undefined || spans[parent].traceId !== span.traceId)
					throw new RangeError("Missing trace parent");
				this.#parents[i] = parent;
				this.#depth[i] = this.#depth[parent] + 1;
				this.#hasChildren[parent] = 1;
			}
			this.#byId.set(span.id, i);
			this.#terms.push(folded([span.id, span.name, span.traceId, span.status].join("\n")));
		}
	}

	search(query: string): string[] {
		const term = folded(query.trim());
		const matches: string[] = [];
		for (let i = 0; i < this.#terms.length; i++) if (this.#terms[i].includes(term)) matches.push(this.#spans[i].id);
		return matches;
	}

	ancestors(id: string): string[] {
		const index = this.#byId.get(id);
		if (index === undefined) return [];
		const path: string[] = [];
		for (let p = this.#parents[index]; p >= 0; p = this.#parents[p]) path.push(this.#spans[p].id);
		return path.reverse();
	}

	window(expanded: readonly string[], limit: number, selected?: string, offset?: number) {
		const open = new Uint8Array(this.#spans.length);
		for (const id of expanded) {
			const index = this.#byId.get(id);
			if (index !== undefined) open[index] = 1;
		}
		const target = selected === undefined ? undefined : this.#byId.get(selected);
		if (target !== undefined) for (let p = this.#parents[target]; p >= 0; p = this.#parents[p]) open[p] = 1;
		const visible = new Int32Array(this.#spans.length);
		let total = 0;
		let position = -1;
		for (let i = 0; i < this.#spans.length; i++) {
			const parent = this.#parents[i];
			if (parent >= 0 && !open[parent]) {
				open[i] = 0;
				continue;
			}
			if (i === target) position = total;
			visible[total++] = i;
		}
		const start = windowStart(total, limit, position, offset);
		const rows = Array.from(visible.subarray(start, Math.min(total, start + limit)), (i) => ({
			span: this.#spans[i],
			depth: this.#depth[i],
			parent: !!this.#hasChildren[i],
			open: !!open[i],
		}));
		return { start, rows, total };
	}
}

interface Tail {
	rows: readonly LogRow[];
	terms: ReadonlyMap<string, string>;
}

/** A bounded feed, not a capture. Only use across updates of the same source and scope.
 * A pause holds a stable, searchable snapshot while ingestion continues in a second bounded window. */
export class LogTail {
	readonly #capacity: number;
	#current: Tail = { rows: [], terms: new Map() };
	#paused?: Tail;
	constructor(capacity = 2_000) {
		if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError("Expected a positive tail capacity");
		this.#capacity = capacity;
	}

	append(rows: readonly LogRow[]) {
		if (!rows.length) return;
		const previous = this.#current;
		const incoming = new Set(rows.map((row) => row.id));
		const byId = new Map(previous.rows.map((row) => [row.id, row]));
		// Last delivery wins for a corrected record. Preserve source order for simultaneous events.
		for (const row of rows) byId.set(row.id, row);
		const kept = [...byId.values()].sort((a, b) => a.at - b.at).slice(-this.#capacity);
		const terms = new Map<string, string>();
		for (const row of kept) {
			const cached = incoming.has(row.id) ? undefined : previous.terms.get(row.id);
			terms.set(row.id, cached ?? folded([row.id, row.service, row.severity, row.traceId, row.message].join("\n")));
		}
		this.#current = { rows: kept, terms };
	}

	pause() {
		this.#paused ??= this.#current;
	}
	resume() {
		this.#paused = undefined;
	}
	get rows() {
		return (this.#paused ?? this.#current).rows;
	}
	search(query: string): LogRow[] {
		const term = folded(query.trim());
		const { rows, terms } = this.#paused ?? this.#current;
		return rows.filter((row) => terms.get(row.id)?.includes(term));
	}
}
