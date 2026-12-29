// A handle's Settings part and its make form: what its sessions are told, and the model they work with.
import { Button, Field, Text, TextArea } from "@earendil-works/elanor-react";
import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import {
	ErrorLine,
	type MakeProps,
	RowHeading,
	RowList,
	RowNote,
	SheetFrame,
	TextRow,
	type ThingSettingsProps,
	useAction,
	useMakeState,
	useMessages,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import type { Brief, HandleKind } from "./contract.ts";
import styles from "./handle.module.css";
import { messages } from "./messages.ts";

export const HANDLE_READ = ["brief"] as const;

/** The sheet the instructions are written in. */
const EDITOR = "instructions";

export function HandleSettings({
	workspace,
	held,
	readOnly,
}: ThingSettingsProps<typeof HandleKind, typeof HANDLE_READ>) {
	const { t } = useMessages(messages);
	const { brief } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const sheet = useSheet();
	const action = useAction(held);
	const changeModel = edit && ((model: ModelChoice | null) => void action.run((ctx) => edit.change({ model }, ctx)));
	return (
		<>
			<RowHeading>{t("instructions")}</RowHeading>
			<RowList>
				<TextRow
					data={{ "data-handle-instructions": "" }}
					empty={t("noInstructions")}
					text={brief.instructions}
					{...(edit === undefined && brief.instructions === "" ? {} : { onChoose: () => sheet.open(EDITOR) })}
				/>
			</RowList>
			<RowNote>{t("instructionsNote")}</RowNote>
			<RowHeading>{t("model")}</RowHeading>
			<ModelRow onChange={changeModel} value={brief.model} workspace={workspace} />
			<ErrorLine text={action.error} />
			{sheet.isOpen(EDITOR) ? (
				<SheetFrame onClose={sheet.close} title={t("instructions")}>
					{edit === undefined ? (
						<Text className={styles.text}>{brief.instructions}</Text>
					) : (
						<InstructionsEditor
							onDone={sheet.close}
							onSave={(instructions, ctx) => edit.change({ instructions }, ctx)}
							start={brief.instructions}
						/>
					)}
				</SheetFrame>
			) : null}
		</>
	);
}

function InstructionsEditor({
	start,
	onSave,
	onDone,
}: {
	readonly start: string;
	readonly onSave: (instructions: string, ctx: Context) => Promise<unknown>;
	readonly onDone: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	const [text, setText] = useState(start);
	const save = async () => {
		const result = await action.run((ctx) => onSave(text, ctx));
		if (result.kind === "done") onDone();
	};
	return (
		<div className={styles.form}>
			<InstructionsField autoFocus onChange={setText} value={text} />
			<ErrorLine text={action.error} />
			<div className={styles.actions}>
				<Button hierarchy="secondary" onClick={onDone}>
					{t("cancel")}
				</Button>
				<Button data-handle-save="" disabled={text === start} onClick={() => void save()} pending={action.pending}>
					{t("save")}
				</Button>
			</div>
		</div>
	);
}

function InstructionsField({
	value,
	onChange,
	autoFocus = false,
	disabled = false,
}: {
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly autoFocus?: boolean;
	readonly disabled?: boolean;
}) {
	const { t } = useMessages(messages);
	return (
		<Field.Root className={styles.field}>
			<Field.Label>{t("instructions")}</Field.Label>
			<TextArea
				autoFocus={autoFocus}
				data-handle-field=""
				disabled={disabled}
				onValueChange={(next: string) => onChange(next)}
				placeholder={t("instructionsPlaceholder")}
				rows={10}
				value={value}
			/>
		</Field.Root>
	);
}

/** The model a handle's sessions work with; none: what new sessions start with at the channel's place. */
function ModelRow({
	workspace,
	value,
	onChange,
}: {
	readonly workspace: WorkspaceId;
	readonly value: ModelChoice | null;
	readonly onChange: ((model: ModelChoice | null) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const models = useSessionModels(workspace, "new");
	return (
		<>
			<RowList>
				<ModelPicker
					models={models.kind === "ready" ? models.rows : undefined}
					value={value}
					variant="rows"
					{...(onChange === undefined ? {} : { onChange, onNone: () => onChange(null) })}
				/>
			</RowList>
			{value === null ? <RowNote>{t("modelNote")}</RowNote> : null}
			<ErrorLine
				text={models.kind === "failed" ? models.error : models.kind === "unavailable" ? models.why : undefined}
			/>
		</>
	);
}

export function HandleMake({ workspace, onState, blocked, prefill }: MakeProps<Partial<Brief>>) {
	const { t } = useMessages(messages);
	const [instructions, setInstructions] = useState(prefill?.instructions ?? "");
	const [model, setModel] = useState<ModelChoice | null>(prefill?.model ?? null);
	useMakeState(onState, () => ({ kind: "ready", input: { instructions, model } }), [instructions, model]);
	return (
		<div className={styles.form} inert={blocked}>
			<RowNote>{t("handleNote")}</RowNote>
			<InstructionsField disabled={blocked === true} onChange={setInstructions} value={instructions} />
			<ModelRow onChange={setModel} value={model} workspace={workspace} />
		</div>
	);
}
