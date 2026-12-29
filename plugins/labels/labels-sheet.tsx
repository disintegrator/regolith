// The sheet a session is labelled in, and the labels are made, changed and deleted in. Without a session it only
// manages the labels.
import { type Context, invalid, MyMarks, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ActionRow,
	AddIcon,
	ErrorLine,
	RowList,
	RowNote,
	SheetFrame,
	SwitchRow,
	useAction,
	useHeld,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useState } from "react";
import { type Label, Labelled, Labels, LABELS_MAX, SessionLabels } from "./contract.ts";
import { markOf } from "./icons.tsx";
import { LabelForm } from "./label-form.tsx";
import { messages } from "./messages.ts";

/** The session to label, with the ids of the labels it had when the sheet was asked for. */
export type LabelledSession = {
	readonly session: WorkspaceId;
	readonly name: string;
	readonly labelIds: readonly string[];
};

const NO_READ = [] as const;

export function LabelsSheet({
	session,
	onClose,
}: {
	readonly session: LabelledSession | undefined;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const [labels, setLabels] = usePreference(Labels);
	const marks = useHeld(MyMarks, {}, NO_READ);
	const action = useAction();
	const [chosen, setChosen] = useState(session?.labelIds ?? []);
	const [form, setForm] = useState<{ readonly label: Label | undefined }>();

	/** Writes the session's labels. The ids first: the flag alone would list a session under no label. */
	const choose = async (ids: readonly string[], ctx: Context) => {
		if (session === undefined) return;
		if (marks.kind !== "ready")
			throw invalid("args", "labels: marks not held", { message: messages.message("notConnected") });
		const on = { workspace: session.session, row: session.session };
		await marks.held.plain.set({ ...on, mark: SessionLabels.name, value: ids.join(",") }, ctx);
		await marks.held.plain.set({ ...on, mark: Labelled.name, value: ids.length > 0 }, ctx);
		setChosen(ids);
	};
	const toggle = (label: Label, on: boolean) =>
		action.run((ctx) => {
			// The ids of labels deleted since go with the first change.
			const known = chosen.filter((id) => id !== label.id && labels.some((each) => each.id === id));
			return choose(on ? [...known, label.id] : known, ctx);
		});

	if (form !== undefined)
		return (
			<SheetFrame onClose={onClose} title={form.label === undefined ? t("newLabel") : t("editLabel")}>
				<LabelForm
					label={form.label}
					labels={labels}
					onCancel={() => setForm(undefined)}
					onRemove={async (label, ctx) => {
						await setLabels(
							labels.filter(({ id }) => id !== label.id),
							ctx,
						);
						setForm(undefined);
					}}
					onSave={async (label, ctx) => {
						const isNew = form.label === undefined;
						await setLabels(
							isNew ? [...labels, label] : labels.map((each) => (each.id === label.id ? label : each)),
							ctx,
						);
						setForm(undefined);
						// A label made while labelling a session is for that session.
						if (isNew) void action.run((then) => choose([...chosen, label.id], then));
					}}
				/>
			</SheetFrame>
		);
	return (
		<SheetFrame onClose={onClose} title={session === undefined ? t("labels") : t("labelsFor", session.name)}>
			{labels.length === 0 ? <RowNote>{t("none")}</RowNote> : null}
			<ErrorLine text={action.error} />
			<RowList>
				{labels.map((label) => {
					const edit = () => setForm({ label });
					const Icon = markOf(label.color, label.icon);
					return session === undefined ? (
						<ValueRow Icon={Icon} key={label.id} label={label.name} onChoose={edit} />
					) : (
						<SwitchRow
							Icon={Icon}
							checked={chosen.includes(label.id)}
							disabled={action.pending || marks.kind !== "ready"}
							key={label.id}
							label={label.name}
							more={{ label: t("edit", label.name), onChoose: edit }}
							onChange={(on) => void toggle(label, on)}
						/>
					);
				})}
				{labels.length < LABELS_MAX ? (
					<ActionRow Icon={AddIcon} label={t("newLabel")} onChoose={() => setForm({ label: undefined })} />
				) : null}
			</RowList>
		</SheetFrame>
	);
}
