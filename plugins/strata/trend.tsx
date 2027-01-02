// Plot, keyboard cursor, editable range and tabular alternative all share the original, unthinned buckets.
import { Button, Input, Table } from "@earendil-works/elanor-react";
import { LayersIcon, RestartAltIcon, ErrorLine, useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	type KeyboardEvent,
	type PointerEvent,
	useLayoutEffect,
	useId,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Action, ZoomIcon } from "./action.tsx";
import type { Scene } from "./board-view.tsx";
import styles from "./board.module.css";
import {
	axisLabels,
	channels,
	columns,
	type Line,
	measurement,
	path,
	ratio,
	sampleAt,
	scale,
	sourceSample,
} from "./plot.ts";
import { plotColors } from "./plot-colors.ts";
import { seriesView, type SeriesMode } from "./plot-ranking.ts";
import { plotMessages } from "./plot-messages.ts";
import { Markers } from "./evidence.tsx";
import { boundedInterval, clock, duration, instant, period, typedInterval } from "./inspection.ts";
import type { Interval, Panel, Series } from "./model.ts";
import { PanelTitle } from "./panels.tsx";
import plot from "./trend.module.css";
import { viewMessages } from "./view-messages.ts";

function tick(at: number, ms: number) {
	if (ms >= 86_400_000) return instant(at).slice(5, 16);
	return clock(at).slice(0, ms < 4000 ? 12 : ms < 240_000 ? 8 : 5);
}

// A private result supplies only its own streams and clock, never a board or evidence actions.
type TrendScene =
	| Scene
	| (Pick<Scene, "cursor" | "focus" | "update" | "hold" | "engine" | "reveal"> & {
			series: Series[];
			controls?: "compact" | "expanded";
			noData: string;
			window: Interval;
			lights: { intervals: Interval[] };
	  });

export function Trend({ scene, panel }: { scene: TrendScene; panel: Extract<Panel, { kind: "plot" }> }) {
	const { t } = useMessages(viewMessages);
	const { engine, focus, update } = scene;
	const { blocks, series } = "capture" in scene ? scene.capture.frames : { blocks: undefined, series: scene.series };
	const extent = "capture" in scene ? scene.capture.definition.scope.window : scene.window;
	const window = focus.zoom ?? extent;
	const { t: label } = useMessages(plotMessages);
	const all = useMemo(
		() =>
			channels(blocks ?? series, panel.series).map((stream) =>
				columns(stream, engine, window, scene.cursor.buffers, blocks),
			),
		[blocks, series, panel.series, engine, window, scene.cursor.buffers],
	);
	const searchable = all.length > 8 && all.every((line) => line.series.unit === all[0].series.unit);
	const dataset = blocks ?? series;
	const summary = useRef<HTMLElement>(null);
	const [query, setQuery] = useState<{
		dataset: typeof dataset;
		reveal: number;
		filter: string;
		mode: SeriesMode;
		visible?: Set<string>;
	}>();
	// A new dataset may reuse every ID. Explicit restores must also reveal their
	// original selection, whereas a zoom just recomputes the scores.
	const current = query?.dataset === dataset && query.reveal === scene.reveal ? query : undefined;
	if (query && !current) setQuery(undefined);
	const filter = current?.filter ?? "";
	const mode = current?.mode ?? "all";
	const change = (filter: string, mode: SeriesMode, visible?: Set<string>) => {
		scene.hold?.();
		setQuery({ dataset, reveal: scene.reveal, filter, mode, visible });
	};
	const {
		visible: legend,
		matched,
		unsafe,
	} = useMemo(() => seriesView(all, filter, mode, engine), [all, filter, mode, engine]);
	// The legend retains hidden buttons so they can be added back. A zoom can
	// replace the entire top five; never leave an empty plot after reranking.
	const visible = current?.visible;
	const lines = useMemo(() => {
		if (!visible) return legend;
		const subset = legend.filter((line) => visible.has(line.series.id));
		return subset.length ? subset : legend;
	}, [legend, visible]);
	// Keep the original palette even when a different subset wins after zooming.
	const palette = useMemo(() => {
		const colors = plotColors(all.map((line) => line.series));
		return new Map(
			all.map((line, i) => {
				const { rank, hue, tone } = colors[i];
				return [
					line,
					{ "data-color": rank, style: { "--series-hue": hue, "--series-tone": tone } as React.CSSProperties },
				];
			}),
		);
	}, [all]);
	const colors = useMemo(() => lines.map((line) => palette.get(line)!), [lines, palette]);
	const dense = searchable || ("series" in scene && all.length > (scene.controls ? 2 : 8));
	const compact = "series" in scene && scene.controls === "compact";
	const selected = "series" in scene && focus.panel !== panel.id ? undefined : focus.selection.series;
	const active = lines.find(({ series }) => series.id === selected) ?? lines.find((line) => line.latest) ?? lines[0];
	const hidden =
		selected && active?.series.id !== selected ? all.find((line) => line.series.id === selected) : undefined;
	const choose = (id: string, toggle: boolean) => {
		scene.cursor.move();
		const next = new Set(lines.map((line) => line.series.id));
		if (toggle) {
			if (!next.delete(id)) next.add(id);
		} else {
			const restore = next.size === 1 && next.has(id);
			next.clear();
			if (!restore) next.add(id);
		}
		// Clicking the last visible series restores the full legend.
		const subset = next.size && next.size < legend.length ? next : undefined;
		change(filter, mode, subset);
		const series =
			next.has(id) || legend.length === 1
				? id
				: selected && subset?.has(selected)
					? selected
					: subset?.values().next().value;
		const { series: _, ...selection } = focus.selection;
		update({ ...focus, panel: panel.id, selection: series ? { ...selection, series } : selection });
	};
	// An empty selected layer remains selected. Borrow a populated layer's time
	// axis for navigation only; never substitute its values for the selection.
	const timeline = active?.latest ? active : lines.find((line) => line.latest);
	// Filters and zoom never change the evidence selection. An explicit new
	// interval, however, belongs to the line being inspected, not a hidden one.
	const select = (interval: Interval) => {
		scene.hold?.();
		update({
			...focus,
			panel: panel.id,
			selection: { ...focus.selection, interval, ...(active ? { series: active.series.id } : {}) },
		});
	};
	const zoom = focus.selection.interval;
	const chosen = zoom ?? window;
	const display = panel.display ?? "line";
	return (
		<>
			<div className={styles.between}>
				<PanelTitle panel={panel} />
				{display !== "value" &&
					(lines.length === 1 || selected === active?.series.id) &&
					active?.first !== undefined &&
					active.max !== undefined && (
						<strong className={plot.headline}>
							{label(
								"firstPeak",
								measurement(active.first, active.series.unit),
								measurement(active.max, active.series.unit),
							)}
						</strong>
					)}
				{panel.threshold && (
					<span className={styles.warning}>
						{t("threshold", measurement(panel.threshold.value, panel.threshold.unit))}
					</span>
				)}
				{(!compact || (zoom && focus.panel === panel.id) || focus.zoom) && (
					<div className={styles.line}>
						{focus.zoom && <span className={styles.secondary}>{t("zoomed", period(window))}</span>}
						<Action
							label={t("zoom")}
							data-strata-zoom=""
							disabled={!zoom || (zoom.from === window.from && zoom.to === window.to)}
							onClick={() => update({ ...focus, zoom })}
						>
							<ZoomIcon />
						</Action>
						{focus.zoom && (
							<Action
								label={t("reset")}
								data-strata-reset=""
								onClick={() => {
									const { zoom: _, ...rest } = focus;
									update(rest);
								}}
							>
								<RestartAltIcon />
							</Action>
						)}
					</div>
				)}
			</div>
			{(filter.trim() || mode !== "all") && (
				<div className={styles.line}>
					<span role="status">
						{label("countSeries", lines.length, all.length)}
						{mode !== "all" && ` · ${label(mode)}`}
						{filter.trim() && (
							<>
								{" "}
								· <bdi data-sensitive="">{filter.trim()}</bdi>
							</>
						)}
					</span>
					<Action
						label={label("resetSeries")}
						onClick={() => {
							change("", "all");
							summary.current?.focus();
						}}
					>
						<RestartAltIcon />
					</Action>
				</div>
			)}
			{hidden && <p className={styles.warning}>{label("hiddenSeries", hidden.series.label)}</p>}
			{unsafe > 0 && <p className={styles.warning}>{label("unsafeMeans", unsafe)}</p>}
			{searchable && (
				<details className={plot.legend} data-strata-display={display}>
					<summary ref={summary}>
						{label("filterSeries")} · {label("series", all.length)}
					</summary>
					<div className={plot.filters}>
						<input
							type="search"
							data-sensitive=""
							autoCapitalize="none"
							autoCorrect="off"
							autoComplete="off"
							spellCheck={false}
							aria-label={label("filterSeries")}
							placeholder={label("filterSeries")}
							value={filter}
							onChange={(event) => change(event.target.value, mode)}
						/>
						<select
							aria-label={label("showSeries")}
							value={mode}
							onChange={(event) => change(filter, event.target.value as SeriesMode)}
						>
							{(["all", "peak", "mean"] as const).map((value) => (
								<option key={value} value={value}>
									{label(value)}
								</option>
							))}
						</select>
					</div>
				</details>
			)}
			{legend.length > 0 && (
				<Legend
					{...{ legend, lines, palette, dense, display, choose }}
					reset={
						!filter.trim() && mode === "all" && lines.length < legend.length
							? () => change(filter, mode)
							: undefined
					}
				/>
			)}
			{!active && searchable && unsafe === 0 && (
				<p className={styles.empty}>{label(matched ? "noRank" : "noMatch")}</p>
			)}
			{(active || !searchable) && active?.max === undefined && (
				<p className={styles.empty}>
					{timeline && active ? `${active.series.label} · ` : null}
					{"noData" in scene && !focus.zoom ? scene.noData : t("noSamples")}
				</p>
			)}
			{timeline && active && (
				<Plot
					key={`${scene.reveal}/${active.series.id}`}
					{...{ active, timeline, lines, colors, dense, scene, window, select, display }}
					highlighted={selected === active.series.id}
					threshold={panel.threshold?.value}
				/>
			)}
			{"review" in scene && <Markers scene={scene} panel={panel} />}
			{!compact && (!searchable || active) && (
				<TimeForm
					key={scene.reveal}
					hold={scene.hold}
					interval={chosen}
					window={extent}
					select={(interval) => {
						scene.cursor.move();
						select(interval);
					}}
				/>
			)}
			{!compact && active && active.end > active.start && <Values line={active} dense={dense} />}
		</>
	);
}

function Legend({
	legend,
	lines,
	palette,
	dense,
	display,
	choose,
	reset,
}: {
	legend: Line[];
	lines: Line[];
	palette: Map<Line, PlotProps["colors"][number]>;
	dense: boolean;
	display: PlotProps["display"];
	choose: (id: string, toggle: boolean) => void;
	reset?: () => void;
}) {
	const { t: label } = useMessages(plotMessages);
	const { t } = useMessages(viewMessages);
	const [multiple, setMultiple] = useState(false);
	const [focused, setFocused] = useState<string>();
	const tabStop = legend.find((line) => line.series.id === focused) ?? legend[0];
	const group = useRef<HTMLDivElement>(null);
	const help = useId();
	const visible = new Set(lines);
	return (
		<div className={plot.legendBar} data-strata-display={display}>
			{legend.length > 1 && (
				<>
					<span hidden id={help}>
						{label("legendHelp")}
					</span>
					<div className={plot.legendTools}>
						<Action
							label={label("multiple")}
							aria-pressed={multiple}
							semantic={multiple ? "information" : "neutral"}
							onClick={() => setMultiple(!multiple)}
						>
							<LayersIcon />
						</Action>
						{reset && (
							<Action
								label={label("resetSeries")}
								onClick={() => {
									reset();
									group.current?.querySelector<HTMLButtonElement>("[tabindex='0']")?.focus();
								}}
							>
								<RestartAltIcon />
							</Action>
						)}
					</div>
				</>
			)}
			<div ref={group} className={plot.keys} role="group" aria-label={label("series", legend.length)}>
				{legend.map((line, i) => {
					const { series, latest } = line;
					const value = latest?.value == null ? t("missingValue") : measurement(latest.value, series.unit);
					const bucket = label("bucket", series.aggregation, duration(series.stepMs));
					return (
						<div className={plot.entry} key={series.id}>
							<button
								type="button"
								tabIndex={line === tabStop ? 0 : -1}
								onFocus={() => setFocused(series.id)}
								data-strata-series={series.id}
								aria-pressed={visible.has(line)}
								aria-describedby={legend.length > 1 ? help : undefined}
								title={[
									series.label,
									bucket,
									label("latestValue", value),
									...(legend.length > 1 ? [label("legendHelp")] : []),
								].join("\n")}
								onClick={(event) =>
									choose(series.id, multiple || event.shiftKey || event.ctrlKey || event.metaKey)
								}
								onKeyDown={(event) => {
									if (event.shiftKey && (event.key === "Enter" || event.key === " ")) {
										event.preventDefault();
										if (!event.repeat) choose(series.id, true);
										return;
									}
									const step =
										event.key === "ArrowUp" || event.key === "ArrowLeft"
											? -1
											: event.key === "ArrowDown" || event.key === "ArrowRight"
												? 1
												: 0;
									if (!step) return;
									event.preventDefault();
									const buttons = group.current?.querySelectorAll<HTMLButtonElement>("[data-strata-series]");
									buttons?.[(i + step + legend.length) % legend.length].focus();
								}}
							>
								<span
									aria-hidden="true"
									className={plot.key}
									{...palette.get(line)}
									data-offset={series.offsetMs > 0 || undefined}
								/>
								<bdi>{series.label}</bdi>
							</button>
							{!dense && <span className={styles.secondary}>{bucket}</span>}
							{display === "value" && visible.has(line) && (
								<strong className={plot.headline} data-strata-value={series.id}>
									{label("latestValue", value)}
								</strong>
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}

type PlotProps = {
	scene: TrendScene;
	active: Line;
	timeline: Line;
	lines: Line[];
	colors: { "data-color": number; style: React.CSSProperties }[];
	highlighted: boolean;
	dense: boolean;
	window: Interval;
	display: "points" | "value" | "line";
	threshold?: number;
	select: (interval: Interval) => void;
};

function Plot(props: PlotProps) {
	const { scene, lines, colors, highlighted, window, threshold, display, active, select } = props;
	const { engine, lights } = scene;
	// Measure before paint instead of building and discarding a provisional path for every layer.
	const [width, setWidth] = useState(0);
	const domain = useMemo(() => scale(lines, threshold), [lines, threshold]);
	const paths = useMemo(
		() =>
			!width
				? []
				: lines.map((line) => path(engine, line, width, window, domain, display === "points", scene.cursor.writer)),
		[engine, lines, width, window, domain, display, scene.cursor.writer],
	);
	const events =
		"capture" in scene
			? scene.capture.frames.events.filter((item) => item.at >= window.from && item.at < window.to)
			: [];
	const percent = (at: number) => `${100 * ratio(at, window)}%`;
	const band = (range: Interval, key: string, selected: boolean) => {
		if (range.to <= window.from || range.from >= window.to) return null;
		const from = Math.max(window.from, range.from);
		const to = Math.min(window.to, range.to);
		return (
			<rect
				key={key}
				className={selected ? plot.selected : plot.band}
				x={percent(from)}
				width={Math.max(1, (width * (to - from)) / (window.to - window.from))}
				height="100"
			/>
		);
	};
	const positions = width >= 440 ? 4 : width >= 260 ? 2 : 1;
	const curve = (line: Line, i: number) => (
		<path
			key={line.series.id}
			d={paths[i]}
			className={plot.curve}
			{...colors[i]}
			data-strata-series-id={line.series.id}
			data-highlighted={highlighted ? active === line : undefined}
			data-offset={line.series.offsetMs > 0 || undefined}
			data-current={active === line || undefined}
		/>
	);
	const backdrop = width > 0 && (
		<svg viewBox={`0 0 ${width} 100`} preserveAspectRatio="none" aria-hidden="true">
			{[0, 25, 50, 75, 100].map((y) => (
				<line key={y} className={plot.grid} x2={width} y1={y} y2={y} />
			))}
			{"review" in scene &&
				scene.review.anchors.map(
					({ id, focus }) => focus.selection.interval && band(focus.selection.interval, id, false),
				)}
			{lights.intervals.map((range, i) => band(range, `chosen${i}`, true))}
			{threshold !== undefined && (
				<line x2={width} y1={domain.y(threshold)} y2={domain.y(threshold)} className={plot.threshold} />
			)}
			{events.map((item) => (
				<line key={item.id} x1={percent(item.at)} x2={percent(item.at)} y2={100} className={plot.event} />
			))}
			{highlighted ? (
				<>
					{lines.map((line, i) => line !== active && curve(line, i))}
					{curve(active, lines.indexOf(active))}
				</>
			) : (
				lines.map(curve)
			)}
		</svg>
	);
	const axis = (
		<div className={plot.axis} aria-hidden="true">
			{Array.from({ length: positions + 1 }, (_, i) => (
				<span key={i}>
					{tick(window.from + ((window.to - window.from) * i) / positions, window.to - window.from)}
				</span>
			))}
		</div>
	);
	const flags = events.map((item) => (
		<span key={item.id} className={plot.flag} aria-hidden="true" style={{ insetInlineStart: percent(item.at) }}>
			▾ {item.label}
		</span>
	));
	const buttons = events.length > 0 && (
		<div className={styles.line}>
			{events.map((item) => (
				<Button
					key={item.id}
					hierarchy="tertiary"
					onClick={() => {
						scene.cursor.move();
						select(boundedInterval(item.at, item.at + 1, window));
					}}
				>
					{item.label} · {clock(item.at)}
				</Button>
			))}
		</div>
	);
	const labels = (
		<div className={plot.y} data-strata-y-axis="" aria-hidden="true">
			{axisLabels(domain.ticks, active.series.unit).map((label, i) => (
				<span key={i}>{label}</span>
			))}
		</div>
	);
	return <Inspector {...props} {...{ setWidth, domain, flags, buttons, backdrop, axis, labels }} />;
}

/** Only the slider, overlay and readout need a new render on cursor movement. */
function Inspector({
	scene,
	colors,
	active,
	timeline,
	lines,
	dense,
	window,
	select,
	display,
	setWidth,
	domain,
	flags,
	buttons,
	backdrop,
	axis,
	labels,
}: PlotProps & {
	setWidth: (width: number) => void;
	domain: ReturnType<typeof scale>;
	flags: React.ReactNode;
	buttons: React.ReactNode;
	backdrop: React.ReactNode;
	axis: React.ReactNode;
	labels: React.ReactNode;
}) {
	const { t } = useMessages(viewMessages);
	const { lights, cursor } = scene;
	const compact = "series" in scene && scene.controls === "compact";
	const { times, values, series, start, end } = timeline;
	const chart = useRef<HTMLDivElement>(null);
	const help = useId();
	const description = useId();
	const positionAt = useSyncExternalStore(cursor.subscribe, cursor.read);
	const [choosing, setChoosing] = useState(false);
	const [anchor, setAnchor] = useState<number>();
	const drag = useRef<{ x: number; index: number }>(undefined);
	const limit = (n: number) => Math.max(start, Math.min(end - 1, n));
	// Regular buckets: choose the earlier on ties without copying buffers on pointer movement.
	const nearest = (at: number) => {
		if (times[start] < window.from && at < times[start] + series.stepMs) return start;
		return limit(Math.ceil((at - times[0]) / series.stepMs - 0.5));
	};
	const initial = nearest(lights.intervals[0]?.from ?? (display === "value" ? times[end - 1] : window.from));
	const at =
		positionAt !== undefined && positionAt + series.stepMs > window.from && positionAt < window.to
			? positionAt
			: times[initial];
	const index = nearest(at);
	const visibleAt = Math.max(at, window.from);
	const alignedClock = clock(at);
	const [overlay, showOverlay] = useState<"above" | "below">();
	const popup = useRef<HTMLDivElement>(null);
	const activeIndex = lines.indexOf(active);
	const inspect = (line: Line, i: number) => {
		const sample = sampleAt(line, at);
		const time = sample ? (sample.at === at ? alignedClock : clock(sample.at)) : "—";
		const value = sample?.value == null ? t("missingValue") : measurement(sample.value, line.series.unit);
		return { line, i, time, value };
	};
	// Only the hovered panel needs every row on a shared cursor update.
	const rows = overlay || !dense ? lines.map(inspect) : [inspect(active, activeIndex)];
	const readout = dense && overlay ? [rows[activeIndex]] : rows;
	const row = ({ line, i, time, value }: (typeof rows)[number], floating: boolean) => (
		<div key={line.series.id} className={plot.sample} data-active={line === active || undefined}>
			<span
				aria-hidden="true"
				className={plot.key}
				{...colors[i]}
				data-offset={line.series.offsetMs > 0 || undefined}
			/>
			<bdi title={line.series.label}>
				{line.series.label}
				{floating && time !== alignedClock && <small> · {time}</small>}
			</bdi>
			{!floating && <span>{time}</span>}
			<strong>{value}</strong>
		</div>
	);
	useLayoutEffect(() => {
		const element = chart.current;
		if (!element) return;
		setWidth(Math.max(1, Math.ceil(element.getBoundingClientRect().width)));
		const observer = new ResizeObserver(([entry]) => setWidth(Math.max(1, Math.ceil(entry.contentRect.width))));
		observer.observe(element);
		// Scroll the list without moving away from the bucket being inspected.
		const wheel = (event: WheelEvent) => {
			const list = popup.current;
			if (!list || event.ctrlKey || event.metaKey || !event.deltaY) return;
			const previous = list.scrollTop;
			const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientHeight : 1;
			list.scrollTop += event.deltaY * unit;
			if (list.scrollTop !== previous) event.preventDefault();
		};
		element.addEventListener("wheel", wheel, { passive: false });
		return () => {
			observer.disconnect();
			element.removeEventListener("wheel", wheel);
		};
	}, [setWidth]);
	const percent = (time: number) => `${ratio(time, window) * 100}%`;
	const step = series.stepMs;
	const interval = (a: number, b: number) =>
		boundedInterval(times[Math.min(a, b)], times[Math.max(a, b)] + step, window);
	const cancel = () => {
		setAnchor(undefined);
		setChoosing(false);
		cursor.move(undefined, true);
		drag.current = undefined;
	};
	const commit = (next: number, first?: number) => {
		cursor.move(times[next]);
		if (choosing && first === undefined && anchor === undefined) {
			setAnchor(next);
			return;
		}
		select(interval(limit(first ?? anchor ?? next), next));
		cancel();
	};
	const key = (event: KeyboardEvent) => {
		if (event.ctrlKey || event.altKey || event.metaKey) return;
		const origin = index;
		let next = origin;
		switch (event.key) {
			case "ArrowLeft":
			case "ArrowDown":
				next = limit(origin - 1);
				break;
			case "ArrowRight":
			case "ArrowUp":
				next = limit(origin + 1);
				break;
			case "Home":
				next = start;
				break;
			case "End":
				next = end - 1;
				break;
			case "Enter":
			case " ":
				event.preventDefault();
				scene.hold?.();
				commit(origin);
				return;
			case "Escape":
				showOverlay(undefined);
				event.preventDefault();
				cancel();
				cursor.move();
				return;
			default:
				return;
		}
		event.preventDefault();
		scene.hold?.();
		cursor.move(times[next]);
		if (event.shiftKey) {
			setChoosing(true);
			setAnchor(anchor ?? origin);
		}
	};
	const position = (event: PointerEvent<HTMLDivElement>) => {
		const bounds = event.currentTarget.getBoundingClientRect();
		return nearest(window.from + (window.to - window.from) * ((event.clientX - bounds.left) / bounds.width));
	};
	const previewBand = anchor === undefined ? undefined : interval(limit(anchor), index);
	return (
		<>
			<div className={plot.frame} data-display={display}>
				{labels}
				<div
					className={plot.viewport}
					onPointerLeave={() => {
						showOverlay(undefined);
						cursor.move(undefined, true);
					}}
				>
					<div
						ref={chart}
						role="slider"
						tabIndex={0}
						aria-label={t("inspect")}
						aria-describedby={`${description} ${help}`}
						aria-valuemin={start}
						aria-valuemax={end - 1}
						aria-valuenow={index}
						aria-valuetext={readout
							.map(({ line, time, value }) => `${line.series.label} · ${time} · ${value}`)
							.join("; ")}
						data-strata-plot=""
						className={plot.chart}
						onKeyDown={key}
						onPointerDown={(event) => {
							if (event.button !== 0 || !event.isPrimary) return;
							showOverlay(undefined);
							scene.hold?.();
							event.currentTarget.setPointerCapture(event.pointerId);
							drag.current = { x: event.clientX, index: position(event) };
						}}
						onPointerMove={(event) => {
							if (!event.isPrimary) return;
							if (!drag.current && event.pointerType !== "touch" && !overlay) {
								const bounds = event.currentTarget.getBoundingClientRect();
								showOverlay(
									bounds.top > document.documentElement.clientHeight - bounds.bottom ? "above" : "below",
								);
							}
							cursor.move(times[position(event)], true);
							if (drag.current && Math.abs(drag.current.x - event.clientX) > 5 && anchor === undefined)
								setAnchor(drag.current.index);
						}}
						onPointerUp={(event) => {
							if (!drag.current || !event.isPrimary) return;
							const first = drag.current;
							drag.current = undefined;
							commit(position(event), Math.abs(first.x - event.clientX) > 5 ? first.index : undefined);
						}}
						onPointerCancel={cancel}
					>
						{backdrop}
						{previewBand && (
							<span
								aria-hidden="true"
								className={plot.preview}
								style={{
									insetInlineStart: percent(previewBand.from),
									insetInlineEnd: `${100 * (1 - ratio(previewBand.to, window))}%`,
								}}
							/>
						)}
						<span aria-hidden="true" className={plot.cursor} style={{ insetInlineStart: percent(visibleAt) }} />
						{active === timeline && at === times[index] && Number.isFinite(values[index]) && (
							<span
								className={plot.dot}
								aria-hidden="true"
								style={{ insetInlineStart: percent(visibleAt), insetBlockStart: `${domain.y(values[index])}%` }}
							/>
						)}
						{flags}
					</div>
					{overlay && (
						<div className={plot.overlay} data-strata-hover={overlay} ref={popup} tabIndex={-1}>
							<div className={plot.timestamp}>{alignedClock} UTC</div>
							{rows.map((item) => row(item, true))}
						</div>
					)}
				</div>
				{axis}
			</div>
			{buttons}
			<div className={plot.readout} id={description} data-strata-readout="">
				{readout.map((item) => row(item, false))}
			</div>
			{compact && !choosing ? (
				<span id={help} hidden>
					{t("pointHelp")}
				</span>
			) : (
				<div className={styles.line}>
					<Button
						hierarchy="tertiary"
						data-strata-choose=""
						aria-pressed={choosing}
						onClick={() => {
							if (choosing) cancel();
							else {
								scene.hold?.();
								setChoosing(true);
								chart.current?.focus();
							}
						}}
					>
						{t(choosing ? "cancel" : "choose")}
					</Button>
					<span className={styles.secondary} id={help} role="status">
						{anchor !== undefined
							? t("endHelp", clock(times[limit(anchor)]))
							: t(choosing ? "intervalHelp" : "pointHelp")}
					</span>
				</div>
			)}
		</>
	);
}

function TimeForm({
	interval,
	window,
	select,
	hold,
}: {
	hold?: () => void;
	interval: Interval;
	window: Interval;
	select: (interval: Interval) => void;
}) {
	const { t } = useMessages(viewMessages);
	const show = instant(window.from).slice(0, 10) === instant(window.to).slice(0, 10) ? clock : instant;
	const [start, setStart] = useState(() => show(interval.from));
	const [end, setEnd] = useState(() => show(interval.to));
	const [error, invalid] = useState(false);
	const identity = `${interval.from}/${interval.to}`;
	const [shown, setShown] = useState(identity);
	if (identity !== shown) {
		setShown(identity);
		setStart(show(interval.from));
		setEnd(show(interval.to));
		invalid(false);
	}
	return (
		<form
			onFocus={() => hold?.()}
			className={plot.form}
			onSubmit={(event) => {
				event.preventDefault();
				const range = typedInterval(start, end, window);
				invalid(!range);
				if (range) select(range);
			}}
		>
			<label>
				{t("from")}
				<Input data-strata-from="" aria-invalid={error} value={start} onValueChange={setStart} />
			</label>
			<label>
				{t("to")}
				<Input data-strata-to="" aria-invalid={error} value={end} onValueChange={setEnd} />
			</label>
			<Button type="submit" data-strata-times="" hierarchy="secondary">
				{t("apply")}
			</Button>
			{error && <ErrorLine text={t("timeError")} />}
		</form>
	);
}

function Values({ line, dense }: { line: Line; dense: boolean }) {
	const { t } = useMessages(viewMessages);
	const [count, show] = useState(50);
	const [open, setOpen] = useState(false);
	return (
		<div>
			<Button
				hierarchy="tertiary"
				aria-label={dense ? `${t("values")} · ${line.series.label}` : undefined}
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				{t("values")}
				{!dense && ` · ${line.series.label}`}
			</Button>
			{open && (
				<>
					<Table.Container>
						<Table.Root>
							<Table.Head>
								<Table.Row>
									<Table.HeaderCell>{t("time")}</Table.HeaderCell>
									<Table.HeaderCell align="end">
										{line.series.aggregation} ({line.series.unit})
									</Table.HeaderCell>
								</Table.Row>
							</Table.Head>
							<Table.Body>
								{Array.from({ length: Math.min(line.end - line.start, count) }, (_, i) => {
									const item = sourceSample(line.series, line.start + i);
									return (
										<Table.Row key={item.at}>
											<Table.Cell>{instant(item.at)}</Table.Cell>
											<Table.Cell align="end">{item.value ?? t("missingValue")}</Table.Cell>
										</Table.Row>
									);
								})}
							</Table.Body>
						</Table.Root>
					</Table.Container>
					{line.end - line.start > count && (
						<Button hierarchy="secondary" onClick={() => show(count + 50)}>
							{t("more")}
						</Button>
					)}
				</>
			)}
		</div>
	);
}
