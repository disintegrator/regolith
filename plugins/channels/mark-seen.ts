// The number of the newest message a person has seen in a channel, kept as their own mark. It only rises.
import { isChordError, MyMarks, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { messageOf, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import * as Effect from "effect/Effect";
import { useEffect } from "react";
import { fromRoam, runRoam } from "../../shared/roam.ts";
import { type ChannelId, ReadUpTo } from "./contract.ts";

const NO_READ = [] as const;

/** Marks the channel read up to message `seen` (0: nothing to mark), and answers why that failed, if it did. */
export function useMarkSeen(workspace: WorkspaceId, channel: ChannelId, seen: number): string | undefined {
	const hold = useHeld(MyMarks, {}, NO_READ);
	const marks = hold.kind === "ready" ? hold.held.plain : undefined;
	const { overlap, error } = useAction(marks);
	useEffect(() => {
		if (marks === undefined || seen === 0) return;
		const write = fromRoam((ctx) =>
			marks.set({ workspace, row: channel, mark: ReadUpTo.name, value: seen }, ctx),
		).pipe(
			// Read further already, on another device or in another tab.
			Effect.catchIf(
				({ cause }) => isChordError(cause, "invalid") && messageOf(cause)?.key === "markBelow",
				() => Effect.void,
			),
		);
		void overlap(async (ctx) => {
			await runRoam(write, ctx);
		});
	}, [marks, workspace, channel, seen, overlap]);
	return error;
}
