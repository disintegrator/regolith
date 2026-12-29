// The sheet a session is labelled in, and the labels are made, changed and deleted in. Without a session it only
// manages the labels.
import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ActionRow,
	AddIcon,
	ErrorLine,
	RowList,
	RowNote,
	SheetFrame,
	SwitchRow,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { type Label, LABELS_MAX } from "./contract.ts";
import { toggledIds } from "./grouping.ts";
import { markOf } from "./icons.tsx";
import { LabelForm } from "./label-form.tsx";
import { useLabelStore } from "./label-store.ts";
import { addLabel, changeLabel, labelSession, removeLabel } from "./labelling.ts";
import { messages } from "./messages.ts";

/** The session to label, with the ids of the labels it had when the sheet was asked for. */
export type LabelledSession = {
	readonly session: WorkspaceId;
	readonly labelIds: readonly string[];
};

export function LabelsSheet({
	session,
	onClose,
}: {
	readonly session: LabelledSession | undefined;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const { labels, canMark, run } = useLabelStore();
	const action = useAction();
	const [chosen, setChosen] = useState(session?.labelIds ?? []);
	const [form, setForm] = useState<{ readonly label: Label | undefined }>();

	const choose = async (ids: readonly string[], ctx: Context) => {
		if (session === undefined) return;
		await run(labelSession(session.session, ids), ctx);
		setChosen(ids);
	};
	const toggle = (label: Label, on: boolean) =>
		action.run((ctx) => choose(toggledIds(chosen, labels, label, on), ctx));

	if (form !== undefined)
		return (
			<SheetFrame onClose={onClose} title={form.label === undefined ? t("newLabel") : t("editLabel")}>
				<LabelForm
					label={form.label}
					labels={labels}
					onCancel={() => setForm(undefined)}
					onRemove={async (label, ctx) => {
						await run(removeLabel(labels, label), ctx);
						setForm(undefined);
					}}
					onSave={async (draft, ctx) => {
						if (form.label !== undefined) {
							await run(changeLabel(labels, { ...form.label, ...draft }), ctx);
							setForm(undefined);
							return;
						}
						const made = await run(addLabel(labels, draft), ctx);
						setForm(undefined);
						// A label made while labelling a session is for that session.
						void action.run((then) => choose([...chosen, made.id], then));
					}}
				/>
			</SheetFrame>
		);
	return (
		<SheetFrame onClose={onClose} title={t("labels")}>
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
							disabled={action.pending || !canMark}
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
