// Where a run stands, from what the server can follow of its session: the session's own summary, and the facts its
// worker told last (`own.ts`).
import type { SessionSummary } from "@earendil-works/pi-roam/v1/sessions";
import type { ToldFacts } from "./own.ts";

/** `quiet`: nobody works and nothing is asked. It counts as settled once it lasts. */
export type Stand = "working" | "needs-you" | "failed" | "stopped" | "quiet";

export type Known = {
	readonly summary: Pick<SessionSummary, "run" | "reason" | "busy" | "answeredAt">;
	/** Null until the session's worker told any. */
	readonly facts: ToldFacts | null;
};

/** The first of these that fits. `open`: the questions still open among those the worker told of. */
export function standOf({ summary: { run, busy, answeredAt }, facts }: Known, open: number): Stand {
	if (facts === null) return "working";
	// A question asked while an agent still works is a number on the card: nothing waits for its answer yet.
	if (open > 0 && !facts.active) return "needs-you";
	// Before `active`, which the worker tells a moment later than the summary: a failure would show as work once more.
	if (busy === 0 && (run === "failed" || run === "stopped")) return run;
	if (busy > 0 || facts.active || facts.wakeAt !== null) return "working";
	// Told before the answer the summary has: the worker's next facts are on their way.
	return facts.at < answeredAt ? "working" : "quiet";
}
