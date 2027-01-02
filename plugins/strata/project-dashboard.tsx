// The advanced builder alone needs a chooser. A prepared dashboard uses its exact registered session.
import { Button, Input } from "@earendil-works/elanor-react";
import { compareNames, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ArrowBackIcon,
	ActionRow,
	locatedThing,
	RowList,
	useLocate,
	useMessages,
	useNames,
	usePageView,
	useThing,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { type ReactNode, useState } from "react";
import { Action } from "./action.tsx";
import type { Props } from "./board-view.tsx";
import boardStyles from "./board.module.css";
import { BoardKind } from "./contract.ts";
import { dashboardMessages } from "./dashboard-messages.ts";
import { SessionDashboard } from "./dashboard-view.tsx";
import styles from "./dashboard.module.css";
import { projectDashboardMessages } from "./project-dashboard-messages.ts";

type Launch = { board: Props; home: WorkspaceId; onBack: () => void };

function Frame({ children, onBack }: { children: ReactNode; onBack: () => void }) {
	const { t } = useMessages(projectDashboardMessages);
	const common = useMessages(dashboardMessages);
	return (
		<div className={boardStyles.board}>
			<section className={`${boardStyles.scroller} ${styles.page}`}>
				<header className={styles.header}>
					<div className={styles.toolbar}>
						<h2>{t("title")}</h2>
						<Action label={common.t("back")} onClick={onBack}>
							<ArrowBackIcon />
						</Action>
					</div>
					<p className={styles.hint}>{t("why")}</p>
				</header>
				{children}
			</section>
		</div>
	);
}

export function ProjectDashboard({ board, home, onBack }: Launch) {
	const { t } = useMessages(projectDashboardMessages);
	const names = useNames();
	const project = useWorkspace(board.workspace, ["children"]);
	const page = usePageView();
	const end = page.kind === "app" || page.kind === "target" ? page.path.at(-1) : undefined;
	const current = end?.kind === SessionWorkspace.name ? end.workspace : undefined;
	const [selected, select] = useState<WorkspaceId>();
	const [filter, search] = useState("");
	const rows =
		project.kind === "ready"
			? project.held.data.children.rows
					.filter((row) => row.kind === SessionWorkspace.name && row.presence.kind === "present")
					.sort(compareNames)
			: [];
	if (selected && !rows.some((r) => r.workspace === selected)) select(undefined);
	else if (selected)
		return (
			<InSession key={selected} {...{ board, home, onBack }} workspace={selected} reset={() => select(undefined)} />
		);
	const visible = rows.filter((row) =>
		names.place(row.kind, row.name).toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
	);
	return (
		<Frame onBack={onBack}>
			{project.kind !== "ready" ? (
				<p role="status">{t(project.kind === "loading" ? "loading" : "failed")}</p>
			) : !rows.length ? (
				<p>{t("empty")}</p>
			) : (
				<>
					{(rows.length > 8 || filter) && (
						<Input
							data-sensitive=""
							autoComplete="off"
							spellCheck={false}
							aria-label={t("search")}
							placeholder={t("search")}
							value={filter}
							onValueChange={search}
						/>
					)}
					{visible.length ? (
						<RowList>
							{visible.map((row) => (
								<ActionRow
									key={row.workspace}
									label={
										<>
											<bdi>{names.place(row.kind, row.name)}</bdi>
											{row.workspace === current && ` · ${t("current")}`}
										</>
									}
									onChoose={() => select(row.workspace)}
								/>
							))}
						</RowList>
					) : (
						<p role="status">{t("none")}</p>
					)}
				</>
			)}
		</Frame>
	);
}

// No AgentConversation, worker or tool holds. Even if the board is editable at home, it
// must be inherited from that exact home and editable in the selected session as well.
export function InSession({
	board,
	home,
	onBack,
	workspace,
	reset,
}: Launch & { workspace: WorkspaceId; reset?: () => void }) {
	const { t } = useMessages(projectDashboardMessages);
	const { thing } = board;
	const [denied, deny] = useState(false);
	const location = useLocate({ kind: "thing", workspace, thing });
	const row = locatedThing(location);
	const hold = useThing(BoardKind, workspace, thing, []);
	const agent = useSessionAgent(sessionOf(workspace), []);
	const loading = location.kind === "loading" || hold.kind === "loading" || agent.kind === "loading";
	const access = hold.kind === "ready" && hold.held.can.read && hold.held.can.edit && hold.held.can.previewOnce;
	const base = board.held.data.manifest.revision;
	if (
		!denied &&
		access &&
		agent.kind === "ready" &&
		agent.held.can.send &&
		location.kind === "ready" &&
		location.path.at(-1)?.kind === SessionWorkspace.name &&
		row?.letIn &&
		row.available &&
		row.from === home
	) {
		const Direct = board.sessionDashboard ?? SessionDashboard;
		return (
			<Direct
				board={{ workspace, thing }}
				base={base}
				access={access}
				home={home}
				onBack={onBack}
				autoRoute={!reset}
			/>
		);
	}
	// Restoring a revoked grant must not reopen a private visit by itself.
	if (!loading && !denied) deny(true);
	if (!reset)
		return (
			<div className={boardStyles.empty}>
				{loading && !denied ? <p role="status">{t("loading")}</p> : <p role="alert">{t("lost")}</p>}
				<Action label={t("back")} onClick={onBack}>
					<ArrowBackIcon />
				</Action>
			</div>
		);
	return (
		<Frame onBack={onBack}>
			{loading && !denied ? <p role="status">{t("loading")}</p> : <p role="alert">{t("unavailable")}</p>}
			<Button onClick={reset}>{t("again")}</Button>
		</Frame>
	);
}
