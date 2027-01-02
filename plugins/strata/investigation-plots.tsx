// One small multiple per signal: share time, never a vertical scale across different units.
import { Button } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState, type CSSProperties } from "react";
import { jsEngine } from "./engine-core.ts";
import { boundedInterval, clock, duration, instant } from "./inspection.ts";
import { investigationMessages } from "./investigation-messages.ts";
import styles from "./investigation.module.css";
import type { Frames, Interval } from "./model.ts";
import { axisLabels, columns, type Line, measurement, path, plotCursor, ratio, scale, sourceSample } from "./plot.ts";
import { plotColors } from "./plot-colors.ts";
import { plotMessages } from "./plot-messages.ts";
import plot from "./trend.module.css";
import { viewMessages } from "./view-messages.ts";

type Props = {
	window: Interval;
	frames: Frames;
	markers: number[];
	interval?: Interval;
	series?: string;
	choose: (interval: Interval, series: string) => void;
};

export function InvestigationPlots(props: Props) {
	const { window, frames, series } = props;
	const { t } = useMessages(investigationMessages);
	const [all, expand] = useState(false);
	const plots = useMemo(() => {
		const { buffers } = plotCursor();
		const streams = frames.blocks ?? frames.series;
		const colors = plotColors(streams);
		return streams.map((stream, index) => ({
			line: columns(stream, jsEngine, window, buffers, frames.blocks),
			color: colors[index],
		}));
	}, [window, frames]);
	if (!plots.length) return null;
	const selected = plots.find(({ line }) => line.series.id === series);
	// A note can name a signal beyond the first two. Keep it visible even on a narrow transcript.
	const pair = plots.slice(0, 2);
	const shown = all ? plots : selected && !pair.includes(selected) ? [pair[0], selected] : pair;
	return (
		<>
			{shown.map(({ line, color }) => (
				<MiniPlot key={line.series.id} {...props} line={line} color={color} />
			))}
			<div className={styles.line}>
				<span>{t("help")}</span>
				{plots.length > 2 && (
					<Button hierarchy="tertiary" aria-expanded={all} onClick={() => expand(!all)}>
						{all ? t("less") : t("moreCharts", plots.length)}
					</Button>
				)}
			</div>
		</>
	);
}

const width = 768;
function MiniPlot({
	window,
	interval,
	series,
	line,
	markers,
	choose,
	color,
}: Props & {
	line: Line;
	color: ReturnType<typeof plotColors>[number];
}) {
	const { t } = useMessages(investigationMessages);
	const common = useMessages(viewMessages);
	const label = useMessages(plotMessages);
	const { stepMs, id, unit, aggregation } = line.series;
	const { start, end, times, values } = line;
	const { from, to } = window;
	const domain = scale([line]);
	const ticks = axisLabels(domain.ticks, unit);
	const percent = (at: number) => `${100 * ratio(at, window)}%`;
	const indexAt = (at: number) => Math.max(start, Math.min(end - 1, Math.floor((at - times[0]) / stepMs)));
	const index = indexAt(interval?.from ?? from);
	const select = (index: number) => {
		const at = times[Math.max(start, Math.min(end - 1, index))];
		choose(boundedInterval(at, at + stepMs, window), id);
	};
	const tick = (at: number) => (to - from >= 86_400_000 ? instant(at).slice(5, 16) : clock(at).replace(/\.000$/, ""));
	if (end <= start)
		return (
			<span>
				{line.series.label} · {common.t("noSamples")}
			</span>
		);
	const sample = sourceSample(line.series, index);
	const readout = `${tick(sample.at)} · ${sample.value == null ? common.t("missingValue") : measurement(sample.value, unit)}`;
	const title = `${line.series.label} · ${label.t("bucket", aggregation, duration(stepMs))}`;
	return (
		<section className={styles.plot} data-highlighted={series === id || undefined}>
			<div className={styles.line}>
				<strong>{title}</strong>
				<span data-strata-readout={id} className={styles.value}>
					{readout}
				</span>
			</div>
			<div className={`${plot.frame} ${styles.frame}`}>
				<div className={plot.y} aria-hidden="true">
					{[0, 2, 4].map((i) => (
						<span key={i}>{ticks[i]}</span>
					))}
				</div>
				<div
					className={`${plot.chart} ${styles.chart}`}
					role="slider"
					tabIndex={0}
					aria-label={t("inspect", line.series.label)}
					aria-valuemin={start}
					aria-valuemax={end - 1}
					aria-valuenow={index}
					aria-valuetext={readout}
					data-strata-plot={id}
					onClick={(event) => {
						const bounds = event.currentTarget.getBoundingClientRect();
						select(indexAt(from + ((event.clientX - bounds.left) / bounds.width) * (to - from)));
					}}
					onKeyDown={(event) => {
						if (event.altKey || event.ctrlKey || event.metaKey) return;
						const moves: Record<string, number> = {
							ArrowLeft: index - 1,
							ArrowDown: index - 1,
							ArrowRight: index + 1,
							ArrowUp: index + 1,
							Home: start,
							End: end - 1,
						};
						if (!Object.hasOwn(moves, event.key)) return;
						event.preventDefault();
						select(moves[event.key]);
					}}
				>
					<svg viewBox={`0 0 ${width} 100`} preserveAspectRatio="none" aria-hidden="true">
						{[0, 50, 100].map((y) => (
							<line key={y} className={plot.grid} x2={width} y1={y} y2={y} />
						))}
						{markers.map((at) => (
							<line key={at} className={plot.event} x1={percent(at)} x2={percent(at)} y2={100} />
						))}
						{interval && (
							<rect
								className={plot.selected}
								x={percent(interval.from)}
								width={Math.max(1, (width * (interval.to - interval.from)) / (to - from))}
								height={100}
							/>
						)}
						<path
							className={plot.curve}
							data-strata-series-id={id}
							data-highlighted={true}
							style={{ "--series-hue": color.hue, "--series-tone": color.tone } as CSSProperties}
							d={path(jsEngine, line, width, window, domain, false)}
						/>
					</svg>
					<span aria-hidden="true" className={plot.cursor} style={{ insetInlineStart: percent(times[index]) }} />
					{Number.isFinite(values[index]) && (
						<span
							aria-hidden="true"
							className={plot.dot}
							style={{ insetInlineStart: percent(times[index]), insetBlockStart: `${domain.y(values[index])}%` }}
						/>
					)}
				</div>
				<div aria-hidden="true" className={plot.axis}>
					<span>{tick(from)}</span>
					<span>{tick(to)}</span>
				</div>
			</div>
		</section>
	);
}
