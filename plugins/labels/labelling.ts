// What a person does with labels: make, change and delete one, and label a session. Effects over a `LabelStore`, which
// the page makes of what it holds (`label-store.ts`) and a test keeps in memory.
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { RoamError } from "../../shared/roam.ts";
import { type Label, Labelled, newLabelId, SessionLabels } from "./contract.ts";
import { labelMark } from "./grouping.ts";

/** A label as the form gives it: without the id of a label kept already. */
export type LabelDraft = Omit<Label, "id">;

/** Where the person's labels and their sessions' marks are written. */
export class LabelStore extends Context.Service<
	LabelStore,
	{
		saveLabels(labels: readonly Label[]): Effect.Effect<void, RoamError>;
		markSession(session: WorkspaceId, mark: string, value: string | boolean): Effect.Effect<void, RoamError>;
	}
>()("regolith.labels/LabelStore") {}

/** Adds a label after `labels`, and answers it. */
export const addLabel = Effect.fnUntraced(function* (labels: readonly Label[], draft: LabelDraft) {
	const store = yield* LabelStore;
	const label: Label = { id: yield* Effect.sync(newLabelId), ...draft };
	yield* store.saveLabels([...labels, label]);
	return label;
});

/** Changes the label with `label`'s id to it, in its place. */
export const changeLabel = Effect.fnUntraced(function* (labels: readonly Label[], label: Label) {
	const store = yield* LabelStore;
	yield* store.saveLabels(labels.map((each) => (each.id === label.id ? label : each)));
});

/** Deletes a label. Its id stays in its sessions' marks until each one's labels change next. */
export const removeLabel = Effect.fnUntraced(function* (labels: readonly Label[], label: Label) {
	const store = yield* LabelStore;
	yield* store.saveLabels(labels.filter(({ id }) => id !== label.id));
});

/** Writes a session's labels. The ids first: the flag alone would list the session under no label. */
export const labelSession = Effect.fnUntraced(function* (session: WorkspaceId, ids: readonly string[]) {
	const store = yield* LabelStore;
	yield* store.markSession(session, SessionLabels.name, labelMark(ids));
	yield* store.markSession(session, Labelled.name, ids.length > 0);
});
