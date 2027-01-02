import { Button } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import styles from "./board.module.css";
import type { DashboardResult } from "./contract.ts";
import { jsEngine } from "./engine-core.ts";
import { period } from "./inspection.ts";
import { liveMessages } from "./live-messages.ts";
import { mcpMessages } from "./mcp-messages.ts";
import type { Focus, Group, Panel } from "./model.ts";
import { PanelGroups } from "./panel-groups.tsx";
import { plotCursor } from "./plot.ts";
import { type DashboardRecipe, dashboardLimits } from "./source/dashboard-recipe.ts";
import { Trend } from "./trend.tsx";
import { viewMessages } from "./view-messages.ts";

type Props = { recipe: DashboardRecipe; result: DashboardResult; hold: () => void };

// Give arbitrary group titles local DOM-safe keys. Keep queries out of the chart model.
function charts(recipe: DashboardRecipe, result: DashboardResult) {
	const groups = new Map<string, Group>();
	const panels = recipe.panels.map(({ id, title, description, display, group }): Panel => {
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
	return { panels, groups: [...groups.values()], scope: { window: result.window, stepMs: dashboardLimits.stepMs } };
}

export function DashboardPanels(props: Props) {
	// A new read retires even an unfinished drag or time edit from the previous result.
	return <Investigation key={props.result.createdAt} {...props} />;
}

function Investigation({ recipe, result, hold }: Props) {
	const { t } = useMessages(viewMessages);
	const { t: label } = useMessages(liveMessages);
	const { t: mcp } = useMessages(mcpMessages);
	const [cursor] = useState(plotCursor);
	const [focus, update] = useState<Focus>({ selection: {} });
	const [alone, isolate] = useState<string>();
	const definition = useMemo(() => charts(recipe, result), [recipe, result]);
	const { interval, series } = focus.selection;
	const selected = result.panels.find((panel) => panel.id === focus.panel)?.series.find((item) => item.id === series);
	return (
		<>
			{(interval || selected) && (
				<div className={styles.line} data-strata-selection="">
					<strong>{t("selection")}</strong>
					<span role="status">{[selected?.label, interval && period(interval)].filter(Boolean).join(" · ")}</span>
					<Button
						hierarchy="tertiary"
						onClick={() => {
							cursor.move();
							update({ selection: {}, zoom: focus.zoom });
						}}
					>
						{t("clear")}
					</Button>
				</div>
			)}
			<PanelGroups definition={definition} alone={alone}>
				{(panel) => {
					if (panel.kind !== "plot") return null;
					const streams = result.panels.find((item) => item.id === panel.id)?.series ?? [];
					const source = recipe.panels.find((item) => item.id === panel.id)?.source;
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
								{definition.panels.length > 1 && (
									<Button
										hierarchy="tertiary"
										data-strata-focus={panel.id}
										aria-label={alone ? label("restore") : label("focus", panel.title)}
										onClick={() => {
											hold();
											isolate(alone ? undefined : panel.id);
										}}
									>
										{alone ? label("restore") : label("focusHere")}
									</Button>
								)}
							</div>
							<Trend
								panel={panel}
								scene={{
									engine: jsEngine,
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
