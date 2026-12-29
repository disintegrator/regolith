// Which channels have messages the reader hasn't seen, as the sidebar's lists say it: the newest message's number beside
// the reader's mark. Kept for the page, since a channel's row is drawn in more than one place, each by itself.
import type { SelectionRow } from "@earendil-works/pi-roam/v1";
import * as Predicate from "effect/Predicate";
import { useCallback, useSyncExternalStore } from "react";
import { ReadUpTo } from "./contract.ts";

/**
 * What a list's row says of a channel: its newest message that counts, how far the reader has read (0: not at all), and
 * how many of its sessions wait for a person.
 */
export type Reading = { readonly newest: number; readonly readUpTo: number; readonly needsYou: number };

export function readingOf({ summary, marks }: Pick<SelectionRow, "summary" | "marks">): Reading {
	return {
		newest: numberIn(summary?.["newest"]),
		readUpTo: numberIn(marks[ReadUpTo.name]),
		needsYou: numberIn(summary?.["needsYou"]),
	};
}

/** A channel never opened has no mark, so all it holds is unread; an empty one has nothing to read. */
export function isUnread({ newest, readUpTo }: Pick<Reading, "newest" | "readUpTo">): boolean {
	return newest > readUpTo;
}

function numberIn(value: unknown): number {
	return Predicate.isNumber(value) ? value : 0;
}

let known: ReadonlyMap<string, Reading> = new Map();
const listeners = new Set<() => void>();

export function noteReadings(readings: ReadonlyMap<string, Reading>): void {
	known = readings;
	for (const listener of listeners) listener();
}

/** What the reader's lists say of `channel`; none while none of them has it. */
export function useReading(channel: string): Reading | undefined {
	return useSyncExternalStore(
		subscribe,
		useCallback(() => known.get(channel), [channel]),
	);
}

/**
 * How far the reader has read once they saw the end of one thread: to its newest message, if every message they hadn't
 * seen is in it. Otherwise the channel stays unread (0): the rest is still to be read.
 */
export function readByThread(
	{ newest, readUpTo }: Pick<Reading, "newest" | "readUpTo">,
	numbers: readonly number[],
): number {
	// A channel's numbers have no gaps, so counting is enough.
	const seen = numbers.filter((n) => n > readUpTo && n <= newest);
	return seen.length === newest - readUpTo ? newest : 0;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}
