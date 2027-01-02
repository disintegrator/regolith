// The private dashboard owns its visit, not an evidence route. Only a recipe is persisted, by explicit registration.
import { Button, SkeletonText } from "@earendil-works/elanor-react";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ConfirmPopover,
	locatedThing,
	type Owned,
	PageConnection,
	SheetFrame,
	useAction,
	useLocate,
	useMessages,
	useNames,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Props } from "./board-view.tsx";
import boardStyles from "./board.module.css";
import { DashboardControls } from "./dashboard-controls.tsx";
import { type DashboardClock, useDashboardCycle, wallClock } from "./dashboard-cycle.ts";
import { dashboardMessages } from "./dashboard-messages.ts";
import { DashboardPanels } from "./dashboard-panels.tsx";
import { type Destination, ReviewDashboard, SourceName } from "./dashboard-review.tsx";
import styles from "./dashboard.module.css";
import { period } from "./inspection.ts";
import { messages } from "./messages.ts";
import { onceMessages } from "./once-messages.ts";
import { Time } from "./preview-details.tsx";
import { type DashboardBinding, validBinding } from "./source/dashboard-recipe.ts";

export type { DashboardClock } from "./dashboard-cycle.ts";
export type DashboardCalls = Pick<
	NonNullable<Props["held"]["can"]["previewOnce"]>,
	| "dashboardSources"
	| "dashboardTools"
	| "loadDashboard"
	| "saveDashboard"
	| "removeDashboard"
	| "prepareDashboard"
	| "approveDashboard"
	| "refreshDashboard"
	| "dashboardCurrent"
	| "pauseDashboard"
	| "revokeDashboard"
>;
export type DashboardAccess = DashboardCalls & Owned;
export type DashboardOptions = {
	board: Pick<Props, "workspace" | "thing">;
	base: number;
	access: DashboardAccess;
	clock?: DashboardClock;
	onBack?: () => void;
	legacy?: ReactNode;
};

export function DashboardEntry({ open }: { open?: () => void }) {
	const { t } = useMessages(dashboardMessages);
	return (
		open && (
			<Button hierarchy="primary" data-strata-dashboard-open="" onClick={open}>
				{t("entry")}
			</Button>
		)
	);
}

export function Dashboard(props: DashboardOptions) {
	const {
		board: { workspace, thing },
		base,
	} = props;
	const names = useNames();
	const location = useLocate({ kind: "thing", workspace, thing });
	const row = locatedThing(location);
	const { t } = useMessages(dashboardMessages);
	if (location.kind === "loading") return <p role="status">{t("loading")}</p>;
	if (
		location.kind !== "ready" ||
		location.path.at(-1)?.kind !== SessionWorkspace.name ||
		!row?.letIn ||
		!row.available
	)
		return null;
	const place = {
		home: row.from ?? workspace,
		base,
		boardName: names.thing(row.kind, row.name),
		sessionPath: location.path.map((p) => names.place(p.kind, p.name)).join(" › "),
	};
	return <Visit key={`${workspace}:${thing}:${place.home}:${base}`} {...props} place={place} />;
}

type Screen = "loading" | "loadError" | "edit" | "ready";
function Visit(props: DashboardOptions & { place: Destination }) {
	const { place, access, board, base, onBack, legacy, clock = wallClock } = props;
	const { t } = useMessages(dashboardMessages);
	const server = useMessages(messages);
	const common = useMessages(onceMessages);
	const connection = useRegistry(PageConnection);
	const online = connection === undefined || connection === "connected";
	const root = useRef<HTMLDivElement>(null);
	const { state, stop, review, approve, hold, reviewing } = useDashboardCycle(props, place, root, online);
	const { phase, plan, result, expanded, issue } = state;
	const [screen, display] = useState<Screen>("loading");
	const [saved, setSaved] = useState<DashboardBinding>();
	const [notice, notify] = useState<"saved" | "removed" | "removeError">();
	const { run: read } = useAction(access);
	const deletion = useAction(access);
	const loaded = useRef(false);
	const load = useCallback(async () => {
		display("loading");
		notify(undefined);
		const answer = await read((ctx) => access.loadDashboard({}, ctx));
		if (answer.kind !== "done" || (answer.value && !validBinding(answer.value))) return display("loadError");
		const binding = answer.value ?? undefined;
		if (binding && binding.session !== sessionOf(board.workspace)) return display("loadError");
		setSaved(binding);
		display(binding ? "ready" : "edit");
	}, [read, access, board.workspace]);
	useEffect(() => {
		if (loaded.current) return;
		loaded.current = true;
		void load();
	}, [load]);
	const remove = async () => {
		const reply = await deletion.run((ctx) => access.removeDashboard({}, ctx));
		if (reply.kind !== "done") {
			notify("removeError");
			display("loadError");
			return;
		}
		setSaved(undefined);
		notify("removed");
		display("edit");
	};
	const heading = useRef<HTMLHeadingElement>(null);
	useLayoutEffect(() => {
		if (screen !== "loading") heading.current?.focus();
	}, [screen]);
	const ready = screen === "ready" && saved;
	const editing = screen === "edit";
	const label = phase === "reading" && result ? "updating" : (phase ?? "ready");
	const actions = (
		<div className={styles.actions}>
			{ready && (
				<>
					{!phase || phase === "paused" ? (
						<Button
							hierarchy="primary"
							aria-haspopup="dialog"
							disabled={!online || deletion.pending}
							onClick={() => {
								notify(undefined);
								void review(ready);
							}}
						>
							{t(phase === "paused" ? "resume" : "review")}
						</Button>
					) : phase === "live" ? (
						<Button hierarchy="primary" onClick={hold}>
							{t("pause")}
						</Button>
					) : (
						phase !== "review" &&
						phase !== "once" && (
							<Button hierarchy="primary" onClick={() => stop("stopped")}>
								{t("stop")}
							</Button>
						)
					)}
					{result && (
						<Button hierarchy="secondary" onClick={() => stop()}>
							{t("discard")}
						</Button>
					)}
					<Button
						hierarchy="secondary"
						disabled={deletion.pending}
						onClick={() => {
							stop();
							notify(undefined);
							display("edit");
						}}
					>
						{t("edit")}
					</Button>
				</>
			)}
			{screen === "loadError" && (
				<Button disabled={!online || deletion.pending} onClick={load}>
					{t("load")}
				</Button>
			)}
			{!phase && (ready || screen === "loadError") && (
				<ConfirmPopover
					trigger={
						<Button hierarchy="tertiary" disabled={!online || deletion.pending}>
							{t("remove")}
						</Button>
					}
					title={t("removeConfirm")}
					text={t("removeHelp")}
					act={t("delete")}
					onConfirm={remove}
				/>
			)}
		</div>
	);
	return (
		<div ref={root} className={boardStyles.board} data-strata-dashboard="">
			<div className={`${boardStyles.scroller} ${styles.page}`} data-selectable="">
				<header className={styles.header}>
					<div className={styles.toolbar}>
						<div className={styles.identity}>
							<strong>{t("private")}</strong>
							<bdi>{place.sessionPath}</bdi>
						</div>
						{onBack && (
							<Button
								hierarchy="tertiary"
								onClick={() => {
									stop();
									onBack();
								}}
							>
								{t("back")}
							</Button>
						)}
					</div>
					<div className={styles.toolbar}>
						<h2 ref={heading} tabIndex={-1}>
							{editing ? t(saved ? "edit" : "new") : ready ? ready.recipe.title : t("entry")}
						</h2>
						{!editing && actions}
					</div>
					{!online && <p role="alert">{t("offline")}</p>}
					{notice && <p role="status">{t(notice)}</p>}
					{issue && online && (
						<p role="status">
							{issue === "dashboardEmpty" ||
							issue === "dashboardTool" ||
							issue === "dashboardReply" ||
							issue === "dashboardUnavailable"
								? server.t(issue)
								: t(issue)}
						</p>
					)}
					{ready && (
						<>
							<div className={styles.status}>
								<strong role="status" data-active={phase === "live" || undefined}>
									{t(label)}
								</strong>
								<span>{ready.recipe.refresh ? t("interval", ready.recipe.refresh) : t("manual")}</span>
								<span>{result ? period(result.window) : t("period", ready.recipe.minutes)}</span>
								{result && (
									<span>
										{common.t("captured")} <Time at={result.createdAt} />
									</span>
								)}
								{plan && (
									<span>
										{common.t("expires")} <Time at={plan.expiresAt} />
									</span>
								)}
							</div>
							<div className={styles.identity}>
								{ready.recipe.filters.map((filter) => (
									<span key={filter.name}>
										<bdi>{filter.label}</bdi> · <code dir="ltr">{filter.value}</code>
									</span>
								))}
							</div>
							<details className={styles.connections} open={!result}>
								<summary>
									{t("sources")} · {ready.bindings.length}
								</summary>
								{(plan?.bindings ?? ready.bindings).map((source) => (
									<SourceName key={source.alias} source={source} />
								))}
							</details>
							{result && <p className={styles.hint}>{t(phase === "paused" ? "pausedHelp" : "visible")}</p>}
						</>
					)}
				</header>
				{screen === "loading" && (
					<div role="status">
						{t("loading")}
						<SkeletonText lines={3} />
					</div>
				)}
				{screen === "loadError" && <p role="alert">{t("loadError")}</p>}
				{editing && (
					<DashboardControls
						{...{ access, board, base, place, saved, clock, online }}
						cancel={() => {
							notify(undefined);
							display("ready");
						}}
						onSave={(binding) => {
							setSaved(binding);
							notify("saved");
							display("ready");
						}}
					/>
				)}
				{ready && !result && !phase && (
					<div className={styles.outline}>
						{ready.recipe.panels.map((panel) => (
							<div key={panel.id}>
								<strong>
									<bdi>{panel.title}</bdi>
								</strong>
								<span>
									{panel.group} · <code dir="ltr">{panel.source}</code>
								</span>
							</div>
						))}
					</div>
				)}
				{phase === "reading" && !result && <SkeletonText lines={5} />}
				{ready && result && <DashboardPanels recipe={ready.recipe} result={result} hold={hold} />}
				{!phase && legacy && (
					<details className={styles.legacy}>
						<summary>{t("legacy")}</summary>
						{legacy}
					</details>
				)}
				{ready && reviewing && plan && expanded && (
					<SheetFrame title={t("review")} onClose={() => stop()}>
						<ReviewDashboard
							place={place}
							sources={plan.bindings}
							binding={ready}
							expanded={expanded}
							plan={plan}
							confirm={approve}
							cancel={() => stop()}
						/>
					</SheetFrame>
				)}
			</div>
		</div>
	);
}
