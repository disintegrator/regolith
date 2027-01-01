import { Button, Stack, Text } from "@earendil-works/elanor-react";
import { compareNames, foldName, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	RowHeading,
	RowList,
	SearchField,
	SheetFrame,
	SwitchRow,
	type ThingViewProps,
	useLinks,
	useLocate,
	useMessages,
	useNames,
	useSheet,
	useThings,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { EditDefinition } from "./author.tsx";
import { Promote } from "./promotion.tsx";
import styles from "./author.module.css";
import { authorMessages } from "./author-messages.ts";
import { BoardKind } from "./contract.ts";

export type BoardProps = Pick<ThingViewProps<typeof BoardKind, readonly ["manifest"]>, "held" | "thing" | "workspace">;

/** Read only the list when asked. Its permissions and links are those of the place the view was opened through. */
export function BoardActions({ workspace, thing, held }: BoardProps) {
	const sheet = useSheet();
	const { t } = useMessages(authorMessages);
	return (
		<>
			<Button hierarchy="tertiary" aria-haspopup="dialog" onClick={() => sheet.open("boards")}>
				{t("boards")}
			</Button>
			{sheet.isOpen("boards") && (
				<SheetFrame title={t("boards")} onClose={sheet.close}>
					<Stack gap="medium">
						<RowHeading>{t("current")}</RowHeading>
						<Text>{t("revision", held.data.manifest.revision)}</Text>
						{held.can.edit && (
							<div className={styles.tools}>
								<EditDefinition current={held.data.manifest} edit={held.can.edit} />
								{held.data.manifest.definition.binding && (
									<Promote definition={held.data.manifest.definition} close={sheet.close} />
								)}
							</div>
						)}
						<Catalogue workspace={workspace} current={thing} />
					</Stack>
				</SheetFrame>
			)}
		</>
	);
}

function Catalogue({ workspace, current }: { workspace: WorkspaceId; current: BoardProps["thing"] }) {
	const { t } = useMessages(authorMessages);
	const names = useNames();
	const located = useLocate({ kind: "thing", workspace, thing: current });
	const list = useThings(workspace, { kind: BoardKind });
	const links = useLinks();
	const [local, setLocal] = useState(false);
	const [query, setQuery] = useState("");
	if (list.kind === "failed") return <ErrorLine text={list.error} />;
	if (list.kind !== "ready") return <Text>{list.kind === "loading" ? t("loading") : t("unavailable")}</Text>;
	const path = located.kind === "ready" ? located.path : [];
	const filter = foldName(query.trim());
	const rows = list.rows
		.filter(
			(row) =>
				row.available &&
				!row.hidden &&
				row.ticks.includes("read") &&
				(!local || row.from === null) &&
				foldName(names.thing(row.kind, row.name)).includes(filter),
		)
		.sort(compareNames);
	return (
		<>
			<SearchField
				placeholder={t("search")}
				value={query}
				onChange={setQuery}
				clearLabel={t("clear")}
				autoFocus={false}
			/>
			<RowList>
				<SwitchRow label={t("local")} checked={local} onChange={setLocal} />
			</RowList>
			{rows.length === 0 ? (
				<Text>{t("empty")}</Text>
			) : (
				<RowList>
					{rows.map((row) => {
						const source = path.find((place) => place.workspace === row.from);
						const origin = source
							? names.place(source.kind, source.name)
							: row.from === null
								? t("here")
								: t("above");
						return (
							<ValueRow
								key={row.thing}
								label={names.thing(row.kind, row.name)}
								description={origin}
								value={row.thing === current ? t("current") : undefined}
								href={links.href({ kind: "thing", workspace, thing: row.thing })}
							/>
						);
					})}
				</RowList>
			)}
		</>
	);
}
