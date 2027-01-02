// A configured board opens on its charts. No registration, worker start or grant follows from a proposal alone.
import { Button } from "@earendil-works/elanor-react";
import { PageConnection, PickRow, RowList, useMessages, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import boardStyles from "./board.module.css";
import { type BoardConfig, useDashboardConnection } from "./dashboard-connection.ts";
import { useDashboardCycle, wallClock } from "./dashboard-cycle.ts";
import { dashboardMessages } from "./dashboard-messages.ts";
import { DashboardLoading, DashboardPanels } from "./dashboard-panels.tsx";
import { dashboardRangeMessages } from "./dashboard-range-messages.ts";
import { DashboardRange } from "./dashboard-range.tsx";
import { DashboardDetails, type Destination, example, SourceName } from "./dashboard-review.tsx";
import styles from "./dashboard.module.css";
import { period } from "./inspection.ts";
import { messages } from "./messages.ts";
import { dashboardWindow } from "./source/dashboard-args.ts";

const inspect = () => {};
type Props = BoardConfig & { place: Destination; advanced: () => void; retry: () => void };

export function LiveBoard(props: Props) {
	const { recipe, place, advanced, clock = wallClock, onBack } = props;
	const { t } = useMessages(dashboardMessages);
	const rangeText = useMessages(dashboardRangeMessages);
	const server = useMessages(messages);
	const connection = useRegistry(PageConnection);
	const online = connection === undefined || connection === "connected";
	const root = useRef<HTMLDivElement>(null);
	const [settings, showSettings] = useState(false);
	const consent = useId();
	const setup = useDashboardConnection(props, root, online);
	const { status, matches, choices, aliases, binding, saved, proposal, ready, pending, release } = setup;
	const enabled = status === "enabled";
	const { state, stop, resume, hold, readRange } = useDashboardCycle(
		props,
		place,
		root,
		online,
		enabled ? saved : undefined,
	);
	const { phase, plan, result, issue, range, waiting } = state;
	// Keep an explicitly started connection just until the live visit has its own hold.
	useEffect(() => {
		if (enabled && (phase === "reading" || phase === "live" || issue)) release();
	}, [enabled, phase, issue, release]);
	const [now] = useState(() => clock.now());
	const minutes = range?.minutes ?? recipe.minutes;
	const window = dashboardWindow(minutes, range?.to ?? clock.now());
	const expanded = useMemo(() => example(binding, now), [binding, now]);
	const active = enabled && (phase === "live" || phase === "reading" || phase === "preparing");
	const busy = pending || status === "checking" || (active && !waiting) || phase === "reading";
	const label =
		enabled || range
			? phase === "reading" && result
				? "updating"
				: (waiting ?? phase ?? "paused")
			: status === "checking"
				? "checkingAccess"
				: "off";
	const ambiguous = !!matches && matches.length > 1;
	const reload = setup.issue === "saveError" || setup.issue === "enableFailed" || setup.issue === "interrupted";
	const sources = plan?.bindings ?? (choices.length ? choices : binding.bindings);
	const details = expanded && (
		<details className={styles.connections}>
			<summary>{t("queries")}</summary>
			<div className={styles.permissions}>
				<p>{t("remembered")}</p>
				<p>{t("permission")}</p>
				<p>{t("privacy")}</p>
				<p>{t("trustHelp")}</p>
				<DashboardDetails automatic {...{ place, binding, sources, expanded, plan }} />
			</div>
		</details>
	);
	if (status === "proposalLost")
		return (
			<div className={boardStyles.empty}>
				<p role="alert">{t("proposalLost")}</p>
				<Button onClick={props.retry}>{t("retry")}</Button>
			</div>
		);
	return (
		<div ref={root} className={boardStyles.board} data-strata-dashboard="">
			<div className={`${boardStyles.scroller} ${styles.page}`} data-selectable="">
				<header className={styles.liveHeader}>
					<div className={styles.toolbar}>
						<h2>
							<bdi>{recipe.title}</bdi>
						</h2>
						<div className={styles.status}>
							<strong role="status" data-active={(phase === "live" && !waiting) || undefined}>
								{t(label)}
							</strong>
							<span>
								{result ? period(result.window) : range ? period(window) : t("period", recipe.minutes)}
							</span>
							<span>{!range && recipe.refresh ? t("interval", recipe.refresh) : t("manual")}</span>
							{range ? (
								<Button
									hierarchy="secondary"
									onClick={() => (enabled ? void resume() : stop())}
									disabled={!online && enabled}
								>
									{rangeText.t(enabled ? "live" : "discard")}
								</Button>
							) : (
								enabled && (
									<Button
										hierarchy="secondary"
										disabled={!online || pending}
										onClick={active ? (phase === "preparing" ? () => stop("stopped") : hold) : resume}
									>
										{t(active ? "pause" : "resume")}
									</Button>
								)
							)}
						</div>
					</div>
					{waiting === "following" && <p className={styles.hint}>{t("followingHelp")}</p>}
					<details className={styles.settings} onToggle={(event) => showSettings(event.currentTarget.open)}>
						<summary>{t("settings")}</summary>
						{settings && (
							<div className={styles.permissions} inert={pending}>
								<div className={styles.identity}>
									<strong>{t("private")}</strong>
									<bdi>{place.sessionPath}</bdi>
								</div>
								{ambiguous && matches && (
									<RowList>
										{aliases.map((alias) => (
											<PickRow
												key={alias}
												label={`${alias} · ${t("server")}`}
												data={{ "data-strata-dashboard-server": alias }}
												options={matches.map((s) => ({
													value: s.source,
													label: s.name ? `${s.name} · ${s.source}` : s.source,
												}))}
												value={choices.find((source) => source.alias === alias)?.source ?? ""}
												placeholder={t("chooseServer")}
												onPick={(id) => setup.choose(alias, id)}
											/>
										))}
									</RowList>
								)}
								{enabled && (
									<>
										<p className={styles.hint}>{t("pauseNote")}</p>
										{details}
									</>
								)}
								<div className={boardStyles.line}>
									{enabled && (
										<Button
											hierarchy="secondary"
											disabled={!online || pending}
											onClick={() => {
												stop();
												void setup.disable();
											}}
										>
											{t("disable")}
										</Button>
									)}
									<Button
										hierarchy="tertiary"
										disabled={pending}
										onClick={() => {
											stop();
											advanced();
										}}
									>
										{t("advanced")}
									</Button>
									{proposal && (
										<Button hierarchy="tertiary" disabled={!online || pending} onClick={setup.dismiss}>
											{t("dismissProposal")}
										</Button>
									)}
									{onBack && (
										<Button
											hierarchy="tertiary"
											disabled={pending}
											onClick={() => {
												stop();
												onBack();
											}}
										>
											{t("back")}
										</Button>
									)}
								</div>
							</div>
						)}
					</details>
					{!online && <p role="alert">{t("offline")}</p>}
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
					{setup.issue && (
						<div className={boardStyles.line}>
							<p role="alert">{t(setup.issue)}</p>
							{reload && (
								<Button hierarchy="secondary" disabled={!online || pending} onClick={props.retry}>
									{t("load")}
								</Button>
							)}
						</div>
					)}
					{pending && <p role="status">{t("connecting")}</p>}
					{status === "advancedOnly" && <p role="status">{t("advancedOnly")}</p>}
					{status === "disableFailed" && !pending && (
						<div className={boardStyles.line}>
							<p role="alert">{t("disableFailed")}</p>
							<Button disabled={!online} onClick={setup.disable}>
								{t("disable")}
							</Button>
						</div>
					)}
					{status === "cold" && !saved && !reload && (
						<div className={boardStyles.line}>
							<Button hierarchy="primary" disabled={!online || pending} onClick={setup.start}>
								{t(recipe.panels.some((panel) => panel.query.kind === "json") ? "connectSources" : "connect")}
							</Button>
							<p className={styles.hint}>{t("cold")}</p>
						</div>
					)}
					{!reload && (status === "noMatch" || status === "unknownSources" || status === "changed") && (
						<div className={boardStyles.line}>
							<p role="status">{t(status)}</p>
							<Button hierarchy="secondary" disabled={!online || pending} onClick={setup.retry}>
								{t("retry")}
							</Button>
						</div>
					)}
					{ambiguous && !ready && !reload && <p role="status">{t("chooseMatch")}</p>}
					{ready && !reload && !range && (
						<div className={styles.enable}>
							<div className={styles.consent}>
								{sources.map((source) => (
									<SourceName key={source.alias} source={source} />
								))}
								<p id={consent}>{t("enableNote", recipe.panels.length, recipe.refresh)}</p>
								{details}
							</div>
							<Button
								hierarchy="primary"
								aria-describedby={consent}
								disabled={!online || pending || !expanded}
								onClick={setup.enable}
							>
								{t("enable")}
							</Button>
						</div>
					)}
					{saved && props.access.readDashboardRange && (enabled || (ready && !reload)) && (
						<DashboardRange
							initial={recipe.minutes}
							enabled={enabled}
							disabled={!online || pending || phase === "reading" || phase === "preparing"}
							now={() => clock.now()}
							read={(minutes, to) => void readRange(saved, minutes, to)}
						/>
					)}
				</header>
				{result && (enabled || range) ? (
					<DashboardPanels
						presentation={props.presentation}
						chartsFirst
						recipe={recipe}
						result={result}
						hold={inspect}
					/>
				) : (
					<DashboardLoading presentation={props.presentation} {...{ recipe, window, busy }} />
				)}
			</div>
		</div>
	);
}
