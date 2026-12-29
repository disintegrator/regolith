// The page's `LabelStore`: the person's preference and marks, through what the page holds of them.
import { type Context, MyMarks } from "@earendil-works/pi-roam/v1";
import { useHeld } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import * as Effect from "effect/Effect";
import { useMemo } from "react";
import { fromRoam, refusal, type RoamError, runRoam } from "../../shared/roam.ts";
import { type Label, Labels } from "./contract.ts";
import { LabelStore } from "./labelling.ts";
import { messages } from "./messages.ts";

const NO_READ = [] as const;

export type LabelStoreHold = {
	readonly labels: readonly Label[];
	/** Whether sessions can be labelled yet: their marks are held. */
	readonly canMark: boolean;
	/** Runs an effect on the store, as the call `ctx` is of. */
	readonly run: <A>(effect: Effect.Effect<A, RoamError, LabelStore>, ctx: Context) => Promise<A>;
};

/** The person's labels, and what writes them and their sessions' marks. */
export function useLabelStore(): LabelStoreHold {
	const [labels, setLabels] = usePreference(Labels);
	const hold = useHeld(MyMarks, {}, NO_READ);
	const marks = hold.kind === "ready" ? hold.held.plain : undefined;
	return useMemo(() => {
		const store = LabelStore.of({
			saveLabels: (next) => fromRoam((ctx) => setLabels([...next], ctx)),
			markSession: (session, mark, value) =>
				marks === undefined
					? Effect.fail(refusal("labels: marks not held", { message: messages.message("notConnected") }))
					: fromRoam((ctx) => marks.set({ workspace: session, row: session, mark, value }, ctx)),
		});
		return {
			labels,
			canMark: marks !== undefined,
			run: (effect, ctx) => runRoam(Effect.provideService(effect, LabelStore, store), ctx),
		};
	}, [labels, setLabels, marks]);
}
