// The sidebar's Labels section: each label with its sessions, folded and unfolded. It stays mounted as long as the
// sidebar does, so it also draws the dots on the session rows and owns the sheet a row's menu asks for.
import { IconButton, SideNavigation } from "@earendil-works/elanor-react";
import { bool, type SelectionRow, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	EditIcon,
	ErrorLine,
	ExpandMoreIcon,
	ChevronRightIcon,
	plugin,
	useAction,
	useMessages,
	usePageSlot,
	useSelection,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { type RailAction, type RailModel, type RailRow, RailRowView } from "@earendil-works/pi-roam/v1/web/coding";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { memo, useEffect, useId, useMemo, useState } from "react";
import { LabelledSessions, Labels } from "./contract.ts";
import { groupByLabel, type LabelGroup, labelIdsOf } from "./grouping.ts";
import { LabelMark, TagIcon } from "./icons.tsx";
import styles from "./labels.module.css";
import { type LabelledSession, LabelsSheet } from "./labels-sheet.tsx";
import { messages } from "./messages.ts";
import { labelsPlugin } from "./plugin.ts";
import { dotRules, useStyleRules } from "./row-dots.ts";

type SessionRow = SelectionRow<WorkspaceId>;

/** Whether a label is folded, by its id, per person on this device. */
const Folded = plugin(labelsPlugin.name).pageSlot<boolean>("folded", {
	initial: false,
	stored: { version: 1, schema: bool() },
});

/** Opens the mounted section's sheet: a menu item runs outside React and has no sheet of its own. */
let openSheet: ((session: LabelledSession) => void) | undefined;

/** "Labels…" in a session row's menu. */
export const LABEL_SESSION: RailAction = {
	id: labelsPlugin.id("label-session"),
	title: messages.message("labelsMenu"),
	icon: TagIcon,
	order: 35,
	appliesTo: (row) => row.kind === "workspace" && row.workspaceKind === SessionWorkspace.name,
	run: async (row) => {
		if (row.kind !== "workspace" || row.presence.kind !== "present") return;
		const session = { session: row.workspace, name: row.name, labelIds: labelIdsOf(row.presence.marks) };
		// The menu closes once this returns. On a phone it is a sheet, and its close takes every sheet above it along.
		setTimeout(() => openSheet?.(session));
	},
};

export function LabelsSection({ root, model }: { readonly root: WorkspaceId; readonly model: RailModel }) {
	const { t } = useMessages(messages);
	const heading = useId();
	const [labels] = usePreference(Labels);
	const list = useSelection(LabelledSessions, { workspace: root, screen: LabelledSessions.name });
	const loading = useAction();
	const rows = list.kind === "ready" ? list.rows : NO_ROWS;
	const groups = useMemo(() => groupByLabel(labels, rows), [labels, rows]);
	useStyleRules(useMemo(() => dotRules(rows, labels, (names) => t("spoken", names)), [rows, labels, t]));

	// Every page, not the first alone: a label's older sessions would be missing without a word.
	const more = list.kind === "ready" && list.moreAfter ? list.more : undefined;
	const { overlap } = loading;
	// oxlint-disable-next-line react/exhaustive-deps -- `rows` asks for the page after the one that just came in.
	useEffect(() => {
		if (more !== undefined) void overlap(more);
	}, [more, overlap, rows]);

	const sheet = useSheet();
	const [asked, setAsked] = useState<LabelledSession>();
	const { open } = sheet;
	useEffect(() => {
		const opener = (session: LabelledSession) => {
			setAsked(session);
			open("labels");
		};
		openSheet = opener;
		return () => {
			if (openSheet === opener) openSheet = undefined;
		};
	}, [open]);

	const error = list.kind === "failed" ? list.error : loading.error;
	return (
		<>
			{groups.length === 0 && error === undefined ? null : (
				<SideNavigation.Root aria-labelledby={heading} data-labels-section="">
					<div className={styles.heading}>
						<span id={heading}>{t("labels")}</span>
						<IconButton
							aria-label={t("manage")}
							density="compact"
							hierarchy="tertiary"
							onClick={() => {
								setAsked(undefined);
								open("labels");
							}}
						>
							<EditIcon />
						</IconButton>
					</div>
					<ErrorLine text={error} />
					{groups.map((group) => (
						<Group group={group} key={group.label.id} model={model} />
					))}
				</SideNavigation.Root>
			)}
			{sheet.isOpen("labels") ? <LabelsSheet onClose={sheet.close} session={asked} /> : null}
		</>
	);
}

const NO_ROWS: readonly SessionRow[] = [];

function Group({ group, model }: { readonly group: LabelGroup<SessionRow>; readonly model: RailModel }) {
	const { label, rows } = group;
	const [folded, setFolded] = usePageSlot(Folded, label.id);
	const name = useId();
	return (
		<SideNavigation.Group aria-labelledby={name} className={styles.group} data-label={label.name} role="group">
			<button aria-expanded={!folded} className={styles.fold} onClick={() => setFolded(!folded)} type="button">
				<LabelMark color={label.color} icon={label.icon} />
				<span className={styles.foldName} id={name}>
					{label.name}
				</span>
				<span>{rows.length}</span>
				{folded ? <ChevronRightIcon /> : <ExpandMoreIcon />}
			</button>
			{folded ? null : (
				<SideNavigation.List className={styles.sessions}>
					{rows.map((row) => (
						<Session key={row.row} model={model} row={row} />
					))}
				</SideNavigation.List>
			)}
		</SideNavigation.Group>
	);
}

/** A session as the sidebar draws every one: its link, its time or status, its menu. */
const Session = memo(function Session({ row, model }: { readonly row: SessionRow; readonly model: RailModel }) {
	const railRow = useMemo((): RailRow => {
		const { touchedAt, attention, summary, marks } = row;
		return {
			kind: "workspace",
			workspace: row.row,
			workspaceKind: row.kind,
			name: row.name,
			path: [row.parent, row.row],
			presence: { kind: "present", touchedAt, attention, summary, marks },
			access: undefined,
		};
	}, [row]);
	return (
		<SideNavigation.Item>
			<RailRowView model={model} row={railRow} />
		</SideNavigation.Item>
	);
});
