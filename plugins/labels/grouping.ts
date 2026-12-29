// Which labels a session has, and the sessions of each label. Pure.
import { type Label, SessionLabels } from "./contract.ts";

/** A row's marks by name, as every session's row in a list carries them. */
export type Marks = Readonly<Record<string, string | number | boolean>>;

/** The ids of the labels in a session's marks. One may be of a label deleted since. */
export function labelIdsOf(marks: Marks): readonly string[] {
	const stored = marks[SessionLabels.name];
	return typeof stored === "string" && stored !== "" ? stored.split(",") : [];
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
