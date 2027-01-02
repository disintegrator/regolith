// The private dashboard owns its visit, not an evidence route. Only a recipe is persisted, by explicit registration.
import { Button, SkeletonText } from "@earendil-works/elanor-react";
import { type Context, sessionOf, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ArrowBackIcon,
	DeleteIcon,
	EditIcon,
	RefreshIcon,
	StopCircleIcon,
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
import { Action, PlaybackIcon } from "./action.tsx";
import type { Props } from "./board-view.tsx";
import boardStyles from "./board.module.css";
import type { DashboardProposal } from "./contract.ts";
import { DashboardControls } from "./dashboard-controls.tsx";
import { type DashboardClock, useDashboardCycle, wallClock } from "./dashboard-cycle.ts";
import { LiveBoard } from "./dashboard-live.tsx";
import { dashboardMessages } from "./dashboard-messages.ts";
import { useDashboardProposal } from "./dashboard-proposal.ts";
import { DashboardPanels } from "./dashboard-panels.tsx";
import { type Destination, ReviewDashboard, SourceName } from "./dashboard-review.tsx";
import styles from "./dashboard.module.css";
import { period } from "./inspection.ts";
import { messages } from "./messages.ts";
import { onceMessages } from "./once-messages.ts";
import { Time } from "./preview-details.tsx";
import { dashboardCharts } from "./source/dashboard-views.ts";
import {
	type DashboardBinding,
	type DashboardPresentation,
	validPresentation,
	validBinding,
} from "./source/dashboard-recipe.ts";

export type { DashboardClock } from "./dashboard-cycle.ts";
type PreviewAccess = NonNullable<Props["held"]["can"]["previewOnce"]>;
export type DashboardCalls = Pick<
	PreviewAccess,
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
> &
	Partial<
		Pick<
			PreviewAccess,
			| "dashboardProposal"
			| "dashboardProposalSession"
			| "dismissDashboardProposal"
			| "registerDashboardProposal"
			| "holdDashboard"
			| "dashboardSession"
			| "dashboardAuto"
			| "setDashboardAuto"
			| "approveDashboardAuto"
			| "dashboardPresentation"
			| "readDashboardRange"
			| "saveDashboardWithViews"
			| "registerDashboardProposalWithViews"
		>
	>;
export type DashboardAccess = DashboardCalls & Owned;
export type DashboardOptions = {
	board: Pick<Props, "workspace" | "thing">;
	base: number;
	access: DashboardAccess;
	clock?: DashboardClock;
	onBack?: () => void;
	legacy?: ReactNode;
	autoRoute?: boolean;
	proposal?: DashboardProposal;
	onForget?: () => void;
	onReload?: () => void;
};

export function DashboardEntry({ open, advanced }: { open?: () => void; advanced?: boolean }) {
	const { t } = useMessages(dashboardMessages);
	return (
		open && (
			<Button hierarchy={advanced ? "secondary" : "primary"} data-strata-dashboard-open="" onClick={open}>
				{t(advanced ? "advanced" : "entry")}
			</Button>
		)
	);
}

// An explicit project-session choice has exactly the same entry as opening that session's board.
export function SessionDashboard(props: DashboardOptions & { home: string }) {
	const { t } = useMessages(dashboardMessages);
	const offer = useDashboardProposal({ ...props, session: true });
	if (offer.pending) return <p role="status">{t("loading")}</p>;
	if (props.autoRoute && offer.failed) return <NotConfigured failed retry={offer.refresh} back={props.onBack} />;
	return <Dashboard {...props} proposal={offer.proposal} onForget={offer.forget} onReload={offer.refresh} />;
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
	const Screen = props.autoRoute ? Configured : Visit;
	return <Screen key={`${workspace}:${thing}:${place.home}:${base}`} {...props} place={place} />;
}

function NotConfigured({ retry, back, failed }: { retry: () => void; back?: () => void; failed?: boolean }) {
	const { t } = useMessages(dashboardMessages);
	return (
		<div className={boardStyles.empty}>
			<p role="alert">{t(failed ? "loadError" : "proposalLost")}</p>
			<Action label={t("retry")} onClick={retry}>
				<RefreshIcon />
			</Action>
			{back && (
				<Action label={t("back")} onClick={back}>
					<ArrowBackIcon />
				</Action>
			)}
		</div>
	);
}

// Resolve presentation on the same private session as the exact saved recipe or proposal.
// A failed metadata read must not turn transformed charts into unrelated raw inputs.
type Configuration = { saved?: DashboardBinding; presentation?: DashboardPresentation };
async function configuration(
	{ access, board, base }: DashboardOptions,
	draft: DashboardProposal | undefined,
	ctx: Context,
): Promise<Configuration | null> {
	const saved = draft ? undefined : ((await access.loadDashboard({}, ctx)) ?? undefined);
	if (saved && (!validBinding(saved) || saved.session !== sessionOf(board.workspace))) return null;
	const recipe = draft?.recipe ?? saved?.recipe;
	if (!recipe || !access.dashboardPresentation) return { saved };
	ctx.abortSignal?.throwIfAborted();
	const presentation = await access.dashboardPresentation({ base, recipe }, ctx);
	if (presentation === null) return { saved };
	return validPresentation(recipe, presentation) ? { saved, presentation } : null;
}

// A direct link resolving to a missing registration is not a request to open the editor.
function Configured(props: DashboardOptions & { place: Destination }) {
	const { access, board, base, proposal, onReload } = props;
	const { t } = useMessages(dashboardMessages);
	const { overlap } = useAction(access);
	const [manual, advanced] = useState(false);
	const [config, configure] = useState<Configuration | null>();
	const [draft, setDraft] = useState(proposal);

	const retry = () => {
		configure(undefined);
		setDraft(undefined);
		onReload?.();
	};
	useEffect(() => {
		if (config !== undefined || manual) return;
		const controller = new AbortController();
		const { signal } = controller;
		queueMicrotask(async () => {
			if (signal.aborted) return;
			const reply = await overlap((ctx) =>
				configuration({ access, board, base }, draft, withAbortSignal(signal, ctx)),
			);
			if (!signal.aborted) configure(reply.kind === "done" ? reply.value : null);
		});
		return () => controller.abort();
	}, [access, overlap, draft, config, manual, board, base]);
	if (manual)
		return (
			<Visit
				{...props}
				onBack={() => {
					advanced(false);
					retry();
				}}
			/>
		);
	if (config === undefined)
		return (
			<div role="status">
				{t("loading")}
				<SkeletonText lines={3} />
			</div>
		);
	const recipe = draft?.recipe ?? config?.saved?.recipe;
	if (!recipe || !config) return <NotConfigured failed={!config} retry={retry} back={props.onBack} />;
	return (
		<LiveBoard
			{...props}
			proposal={draft}
			saved={config.saved}
			presentation={config.presentation}
			recipe={recipe}
			advanced={() => advanced(true)}
			retry={retry}
		/>
	);
}

type Screen = "loading" | "loadError" | "edit" | "ready" | "proposal" | "stale";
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
	// Snapshot the entry only once. A later arrival cannot replace a local draft, a save or a running visit.
	const [proposal] = useState(props.proposal);
	const [screen, display] = useState<Screen>("loading");
	const [presentation, present] = useState<DashboardPresentation>();
	const [saved, setSaved] = useState<DashboardBinding>();
	const [notice, notify] = useState<"saved" | "removed" | "removeError">();
	const { run: read } = useAction(access);
	const deletion = useAction(access);
	const loaded = useRef(false);
	const load = useCallback(async () => {
		display("loading");
		notify(undefined);
		const answer = await read((ctx) => configuration({ access, board, base }, proposal, ctx));
		if (answer.kind !== "done" || !answer.value) return display("loadError");
		setSaved(answer.value.saved);
		present(answer.value.presentation);
		display(proposal ? "proposal" : answer.value.saved ? "ready" : "edit");
	}, [read, access, board, base, proposal]);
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
		present(undefined);
		notify("removed");
		display("edit");
	};
	const heading = useRef<HTMLHeadingElement>(null);
	useLayoutEffect(() => {
		if (screen !== "loading") heading.current?.focus();
	}, [screen]);
	const ready = screen === "ready" && saved;
	const editing = screen === "edit";
	const proposed = screen === "proposal" ? proposal : undefined;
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
						<Action label={t("pause")} onClick={hold}>
							<PlaybackIcon paused={false} />
						</Action>
					) : (
						phase !== "review" &&
						phase !== "once" && (
							<Action label={t("stop")} onClick={() => stop("stopped")}>
								<StopCircleIcon />
							</Action>
						)
					)}
					{result && (
						<Button hierarchy="secondary" onClick={() => stop()}>
							{t("discard")}
						</Button>
					)}
					<Action
						label={t("edit")}
						disabled={deletion.pending}
						onClick={() => {
							stop();
							notify(undefined);
							display("edit");
						}}
					>
						<EditIcon />
					</Action>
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
						<Action label={t("remove")} disabled={!online || deletion.pending}>
							<DeleteIcon />
						</Action>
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
							<Action
								label={t(props.autoRoute ? "backLive" : "back")}
								onClick={() => {
									stop();
									onBack();
								}}
							>
								<ArrowBackIcon />
							</Action>
						)}
					</div>
					<div className={styles.toolbar}>
						<h2 ref={heading} tabIndex={-1}>
							{proposed
								? t("proposed")
								: editing
									? t(saved ? "edit" : "new")
									: ready
										? ready.recipe.title
										: t("entry")}
						</h2>
						{!editing && !proposed && actions}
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
				{screen === "stale" && <p role="alert">{t("proposalLost")}</p>}
				{(editing || proposed) && (
					<DashboardControls
						{...{ access, board, base, place, saved, clock, online, presentation }}
						proposal={proposed}
						onStale={() => {
							props.onForget?.();
							display("stale");
						}}
						onDismiss={() => {
							props.onForget?.();
							onBack?.();
						}}
						cancel={() => {
							notify(undefined);
							display("ready");
						}}
						onSave={(binding, next) => {
							present(next);
							props.onForget?.();
							setSaved(binding);
							notify("saved");
							display("ready");
						}}
					/>
				)}
				{ready && !result && !phase && (
					<div className={styles.outline}>
						{dashboardCharts({ ...ready.recipe, views: presentation?.views }).map((panel) => (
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
				{ready && result && (
					<DashboardPanels presentation={presentation} recipe={ready.recipe} result={result} hold={hold} />
				)}
				{!phase && !proposed && screen !== "loading" && screen !== "stale" && legacy && (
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
