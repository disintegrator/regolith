// The form a label is made and changed in.
import { Button } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	ConfirmSheet,
	ErrorLine,
	InputRow,
	RowList,
	RowNote,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useId, useState } from "react";
import { COLORS, ICONS, type Label, NAME_MAX } from "./contract.ts";
import { LABEL_ICONS } from "./icons.tsx";
import type { LabelDraft } from "./labelling.ts";
import styles from "./labels.module.css";
import { COLOR_NAMES, ICON_NAMES, messages } from "./messages.ts";

export function LabelForm({
	label,
	labels,
	onSave,
	onRemove,
	onCancel,
}: {
	/** The label to change; left out, a new one. */
	readonly label: Label | undefined;
	readonly labels: readonly Label[];
	readonly onSave: (draft: LabelDraft, ctx: Context) => Promise<void>;
	readonly onRemove: (label: Label, ctx: Context) => Promise<void>;
	readonly onCancel: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	const [name, setName] = useState(label?.name ?? "");
	// A new label starts at the first colour no other has.
	const [color, setColor] = useState(
		label?.color ?? COLORS.find((each) => labels.every((other) => other.color !== each)) ?? COLORS[0],
	);
	const [icon, setIcon] = useState(label?.icon ?? null);
	const [removing, setRemoving] = useState(false);
	const trimmed = name.trim();
	const taken = labels.some((other) => other.id !== label?.id && other.name.toLowerCase() === trimmed.toLowerCase());
	const canSave = trimmed !== "" && !taken;
	const save = () => {
		if (canSave) void action.run((ctx) => onSave({ name: trimmed, color, icon }, ctx));
	};
	return (
		<div className={styles.form}>
			<RowList>
				<InputRow
					autoFocus
					label={t("name")}
					onChange={(next) => setName(next.slice(0, NAME_MAX))}
					onSubmit={save}
					placeholder={t("namePlaceholder")}
					value={name}
				/>
			</RowList>
			{taken ? <RowNote>{t("nameTaken")}</RowNote> : null}
			<Choices legend={t("color")}>
				{(group) =>
					COLORS.map((each) => (
						<label className={styles.choice} data-label-color={each} key={each} title={COLOR_NAMES[each]}>
							<input
								aria-label={COLOR_NAMES[each]}
								checked={color === each}
								name={group}
								onChange={() => setColor(each)}
								type="radio"
							/>
							<span className={styles.swatch} />
						</label>
					))
				}
			</Choices>
			<Choices legend={t("icon")}>
				{(group) =>
					[null, ...ICONS].map((each) => {
						const Icon = each === null ? undefined : LABEL_ICONS[each];
						const title = each === null ? t("noIcon") : ICON_NAMES[each];
						return (
							<label className={styles.choice} data-label-color={color} key={each ?? ""} title={title}>
								<input
									aria-label={title}
									checked={icon === each}
									name={group}
									onChange={() => setIcon(each)}
									type="radio"
								/>
								{Icon === undefined ? (
									<span className={styles.none} />
								) : (
									<span className={styles.mark}>
										<Icon />
									</span>
								)}
							</label>
						);
					})
				}
			</Choices>
			<ErrorLine text={action.error} />
			<div className={styles.actions}>
				{label === undefined ? (
					<span />
				) : (
					<Button hierarchy="tertiary" onClick={() => setRemoving(true)}>
						{t("remove")}
					</Button>
				)}
				<Button hierarchy="secondary" onClick={onCancel}>
					{t("cancel")}
				</Button>
				<Button disabled={!canSave} onClick={save} pending={action.pending}>
					{t("save")}
				</Button>
			</div>
			{removing && label !== undefined ? (
				<ConfirmSheet
					act={t("removeAct")}
					onClose={() => setRemoving(false)}
					onConfirm={(ctx) => onRemove(label, ctx)}
					text={t("removeText")}
					title={t("removeTitle", label.name)}
				/>
			) : null}
		</div>
	);
}

/** One choice among radios, which share the group's name. */
function Choices({ legend, children }: { readonly legend: string; readonly children: (group: string) => ReactNode }) {
	return (
		<fieldset className={styles.choices}>
			<legend>{legend}</legend>
			{children(useId())}
		</fieldset>
	);
}
