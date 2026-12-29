// Which labels a session has, and the sessions of each label. Pure.
import * as Predicate from "effect/Predicate";
import { type Label, SessionLabels } from "./contract.ts";

/** A row's marks by name, as every session's row in a list carries them. */
export type Marks = Readonly<Record<string, string | number | boolean>>;

/** The ids of the labels in a session's marks. One may be of a label deleted since. */
export function labelIdsOf(marks: Marks): readonly string[] {
	const stored = marks[SessionLabels.name];
	return Predicate.isString(stored) && stored !== "" ? stored.split(",") : [];
}

/** The mark `labelIdsOf` reads `ids` back from. */
export function labelMark(ids: readonly string[]): string {
	return ids.join(",");
}

/** A session's label ids with `label` on or off. The ids of labels deleted since go with the change. */
export function toggledIds(
	ids: readonly string[],
	labels: readonly Label[],
	label: Label,
	on: boolean,
): readonly string[] {
	const known = ids.filter((id) => id !== label.id && labels.some((each) => each.id === id));
	return on ? [...known, label.id] : known;
}

/** The labels a session has, in the labels' order. */
export function labelsOf(marks: Marks, labels: readonly Label[]): readonly Label[] {
	const ids = new Set(labelIdsOf(marks));
	return labels.filter(({ id }) => ids.has(id));
}

export type LabelGroup<Row> = { readonly label: Label; readonly rows: readonly Row[] };

/** Each label with its sessions, in the labels' order; a label with none is left out. */
export function groupByLabel<Row extends { readonly marks: Marks }>(
	labels: readonly Label[],
	rows: readonly Row[],
): readonly LabelGroup<Row>[] {
	return labels
		.map((label) => ({ label, rows: rows.filter((row) => labelIdsOf(row.marks).includes(label.id)) }))
		.filter((group) => group.rows.length > 0);
}
