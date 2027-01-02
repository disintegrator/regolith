import { SkeletonText } from "@earendil-works/elanor-react";
import { CompressIcon, OpenInFullIcon, CloseIcon, SearchIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import { Action } from "./action.tsx";
import styles from "./board.module.css";
import type { DashboardResult } from "./contract.ts";
import { dashboardMessages } from "./dashboard-messages.ts";
import waiting from "./dashboard-waiting.module.css";
import { jsEngine } from "./engine-core.ts";
import { clock, period } from "./inspection.ts";
import { liveMessages } from "./live-messages.ts";
import { mcpMessages } from "./mcp-messages.ts";
import type { Focus, Group, Interval, Panel } from "./model.ts";
import { PanelGroups } from "./panel-groups.tsx";
import { PanelTitle } from "./panels.tsx";
import { plotMessages } from "./plot-messages.ts";
import { plotCursor } from "./plot.ts";
import { type DashboardPresentation, type DashboardRecipe, dashboardLimits } from "./source/dashboard-recipe.ts";
import { dashboardCharts, dashboardViews } from "./source/dashboard-views.ts";
import plot from "./trend.module.css";
import { Trend } from "./trend.tsx";
import { viewMessages } from "./view-messages.ts";

type Layout = { recipe: DashboardRecipe; presentation?: DashboardPresentation };
type Props = Layout & { result: DashboardResult; hold: () => void; chartsFirst?: boolean };

// Give arbitrary group titles local DOM-safe keys. Keep queries out of the chart model.
function charts({ recipe, presentation }: Layout, window: Interval) {
	const specs = dashboardCharts({ ...recipe, views: presentation?.views });
	const groups = new Map<string, Group>();
	const panels = specs.map(({ id, title, description, display, group }): Panel => {
		if (group && !groups.has(group)) groups.set(group, { id: `group${groups.size}`, title: group, layout: "grid" });
		return {
			kind: "plot",
			input: "series",
			id,
			title,
			description,
			display,
			group: group ? groups.get(group)?.id : undefined,
		};
	});
	return { specs, panels, groups: [...groups.values()], scope: { window, stepMs: dashboardLimits.stepMs } };
}

// Reserve the real grid before a first reading. Neither pending permission nor a slow
// source implies a zero, a sample line, an interactive inspector or a running read.
export function DashboardLoading({
	recipe,
	presentation,
	window,
	busy,
}: Layout & {
	window: Interval;
	busy: boolean;
}) {
	const { t } = useMessages(dashboardMessages);
	const definition = charts({ recipe, presentation }, window);
	return (
		<PanelGroups definition={definition}>
			{(panel) => {
				const spec = definition.specs.find((item) => item.id === panel.id)!;
				return (
					<section
						key={panel.id}
						className={styles.panel}
						aria-label={panel.title}
						aria-busy={busy}
						data-strata-panel={panel.id}
						data-strata-waiting=""
						data-width={definition.panels.length === 1 ? "full" : "half"}
					>
						<PanelTitle panel={panel} />
						<div className={plot.frame} data-display={spec.display}>
							<span>{spec.unit === "per-second" ? "/s" : spec.unit}</span>
							<div className={`${plot.chart} ${waiting.placeholder}`}>
								<div dir="auto">
									{t(busy ? "reading" : "awaiting")}
									{busy && <SkeletonText lines={1} aria-hidden="true" />}
								</div>
							</div>
							<div className={plot.axis}>
								<span>{clock(window.from).slice(0, 5)}</span>
								<span>UTC</span>
								<span>{clock(window.to).slice(0, 5)}</span>
							</div>
						</div>
					</section>
				);
			}}
		</PanelGroups>
	);
}

export function DashboardPanels(props: Props) {
	const { t } = useMessages(dashboardMessages);
	const { recipe, presentation, result } = props;
	const projected = useMemo(
		() => dashboardViews({ ...recipe, views: presentation?.views }, result),
		[recipe, presentation, result],
	);
	if (!projected) return <p role="alert">{t("viewError")}</p>;
	// A new read retires even an unfinished drag or time edit from the previous result.
	return <Investigation key={result.createdAt} {...props} result={projected} />;
}

function Investigation({ recipe, presentation, result, hold, chartsFirst }: Props) {
	const { t } = useMessages(viewMessages);
	const { t: label } = useMessages(liveMessages);
	const { t: chart } = useMessages(plotMessages);
	const { t: mcp } = useMessages(mcpMessages);
	const [cursor] = useState(plotCursor);
	const [focus, update] = useState<Focus>({ selection: {} });
	const [alone, isolate] = useState<string>();
	const [inspecting, inspect] = useState<string>();
	const definition = useMemo(
		() => charts({ recipe, presentation }, result.window),
		[recipe, presentation, result.window],
	);
	const { interval, series } = focus.selection;
	const selected = result.panels.find((panel) => panel.id === focus.panel)?.series.find((item) => item.id === series);
	return (
		<>
			{(interval || selected) && (
				<div className={styles.line} data-strata-selection="">
					<strong>{t("selection")}</strong>
					<span role="status">{[selected?.label, interval && period(interval)].filter(Boolean).join(" · ")}</span>
					<Action
						label={t("clear")}
						onClick={() => {
							cursor.move();
							update({ selection: {}, zoom: focus.zoom });
						}}
					>
						<CloseIcon />
					</Action>
				</div>
			)}
			<PanelGroups definition={definition} alone={alone}>
				{(panel) => {
					if (panel.kind !== "plot") return null;
					const streams = result.panels.find((item) => item.id === panel.id)?.series ?? [];
					const expanded = inspecting === panel.id;
					const source = definition.specs.find((item) => item.id === panel.id)?.source;
					return (
						<section
							key={panel.id}
							data-strata-panel={panel.id}
							aria-label={panel.title}
							className={styles.panel}
							data-width={alone || definition.panels.length === 1 ? "full" : "half"}
							onPointerDownCapture={hold}
							onKeyDownCapture={(event) => {
								if (event.key === "Enter" || event.key === " ") hold();
							}}
						>
							<div className={styles.between}>
								<span className={styles.secondary}>{source}</span>
								<div className={styles.line}>
									{chartsFirst && (
										<Action
											label={chart("detailsFor", panel.title)}
											data-strata-inspect={panel.id}
											aria-expanded={expanded}
											onClick={() => {
												hold();
												inspect(expanded ? undefined : panel.id);
											}}
										>
											<SearchIcon />
										</Action>
									)}
									{definition.panels.length > 1 && (
										<Action
											data-strata-focus={panel.id}
											label={alone ? label("restore") : label("focus", panel.title)}
											onClick={() => {
												hold();
												isolate(alone ? undefined : panel.id);
											}}
										>
											{alone ? <CompressIcon /> : <OpenInFullIcon />}
										</Action>
									)}
								</div>
							</div>
							<Trend
								panel={panel}
								scene={{
									engine: jsEngine,
									controls: chartsFirst ? (expanded ? "expanded" : "compact") : undefined,
									cursor,
									focus,
									update,
									hold,
									reveal: 0,
									window: result.window,
									series: streams,
									noData: mcp("missing"),
									lights: { intervals: interval ? [interval] : [] },
								}}
							/>
						</section>
					);
				}}
			</PanelGroups>
		</>
	);
}
