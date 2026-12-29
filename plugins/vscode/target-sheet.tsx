// The sheet a person says in where a machine's files are, as seen from the computer they sit at.
import { Button, Stack } from "@earendil-works/elanor-react";
import {
	CheckIcon,
	ChoiceRow,
	ComputerIcon,
	InputRow,
	LanIcon,
	RowList,
	RowNote,
	SheetFrame,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { Doubt } from "./decide.ts";
import type { Place } from "./desk.ts";
import { messages } from "./messages.ts";
import { formatAddress, hasPassword, LOCAL, parseAddress, type VsCodeTarget } from "./target.ts";

export function TargetSheet({
	place,
	opens,
	onSave,
	onClose,
}: {
	readonly place: Place;
	/** Whether something opens once this is saved. */
	readonly opens: boolean;
	readonly onSave: (target: VsCodeTarget) => void;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const { decision } = place;
	const now = decision.kind === "open" ? decision.target : undefined;
	const start = now?.kind === "ssh" ? now.address : decision.kind === "ask" ? decision.suggestion : undefined;
	const [kind, setKind] = useState(decision.kind === "ask" ? decision.leaning : decision.target.kind);
	const [typed, setTyped] = useState(start === undefined ? "" : formatAddress(start));
	const address = parseAddress(typed);
	const target: VsCodeTarget | undefined =
		kind === "local" ? LOCAL : address === undefined ? undefined : { kind: "ssh", address };
	const note =
		typed.trim() === "" || address !== undefined ? "addressNote" : hasPassword(typed) ? "noPassword" : "addressWrong";
	const save = () => {
		if (target !== undefined) onSave(target);
	};
	const reason: Doubt | "chosen" = decision.kind === "ask" ? decision.doubt : "chosen";
	return (
		<SheetFrame onClose={onClose} title={t("sheetTitle", place.name ?? t("aMachine"))}>
			<RowNote>{reason === "elsewhere" ? t("elsewhere", location.hostname) : t(reason)}</RowNote>
			<RowList>
				<ChoiceRow
					Icon={ComputerIcon}
					current={kind === "local"}
					data={{ "data-vscode-choice": "local" }}
					description={t("localNote")}
					end={kind === "local" ? <CheckIcon /> : undefined}
					name={t("local")}
					onChoose={() => setKind("local")}
				/>
				<ChoiceRow
					Icon={LanIcon}
					current={kind === "ssh"}
					data={{ "data-vscode-choice": "ssh" }}
					description={t("sshNote")}
					end={kind === "ssh" ? <CheckIcon /> : undefined}
					name={t("ssh")}
					onChoose={() => setKind("ssh")}
				/>
				{kind === "ssh" ? (
					<InputRow
						autoFocus
						data={{ "data-vscode-address": "" }}
						label={t("address")}
						onChange={setTyped}
						onSubmit={save}
						placeholder={t("addressPlaceholder")}
						value={typed}
					/>
				) : null}
			</RowList>
			{kind === "ssh" ? <RowNote>{t(note)}</RowNote> : null}
			<Stack direction="row" gap="small">
				<Button hierarchy="secondary" onClick={onClose}>
					{t("cancel")}
				</Button>
				<Button data-vscode-save="" disabled={target === undefined} onClick={save}>
					{opens ? t("saveAndOpen") : t("save")}
				</Button>
			</Stack>
		</SheetFrame>
	);
}
