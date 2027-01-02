// Everything in this view is local to one frozen result. The only way out is an explicit evidence link.
import { Button } from "@earendil-works/elanor-react";
import { CloseIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { Action } from "./action.tsx";
import { boundedInterval, clock, duration, period, spanInterval } from "./inspection.ts";
import { investigationMessages } from "./investigation-messages.ts";
import { InvestigationPlots } from "./investigation-plots.tsx";
import styles from "./investigation.module.css";
import type { Frames, Interval, Mark, Selection } from "./model.ts";
import { viewMessages } from "./view-messages.ts";

type Props = {
	name: string;
	window: Interval;
	frames: Frames;
	marks: (Mark & { id?: string })[];
	href?: (anchor?: string) => string;
};

type Finding = { note: string; id?: string; selection: Selection; interval: Interval };

function intervalFor({ interval, span, rows }: Selection, frames: Frames, window: Interval) {
	if (interval) return interval;
	const trace = span && frames.spans.find((item) => item.id === span);
	if (trace) return spanInterval(trace, window);
	const log = rows && frames.logs.find((item) => item.id === rows[0]);
	if (log) return boundedInterval(log.at, log.at + 1, window);
}

function findings({ frames, marks, window }: Props) {
	const notes: Finding[] = [];
	for (const { note, id, focus } of marks) {
		const interval = intervalFor(focus.selection, frames, window);
		if (note && interval) notes.push({ note, id, selection: focus.selection, interval });
	}
	for (const { at, id, label } of frames.events) {
		// The full note is authoritative. Its event is only a short flag on the board's timeline.
		if (/^note-\d+$/.test(id) && marks[Number(id.slice(5)) - 1]?.focus.selection.interval?.from === at) continue;
		const interval = boundedInterval(at, at + 1, window);
		notes.push({ note: label, interval, selection: { interval } });
	}
	return notes;
}

export function InvestigationView(props: Props) {
	const { name, window, frames, href } = props;
	const { t } = useMessages(investigationMessages);
	const common = useMessages(viewMessages);
	const [notes] = useState(() => findings(props));
	const [all, expand] = useState(false);
	const [selection, select] = useState<Selection>(notes[0]?.selection ?? {});
	const active = notes.find((note) => note.selection === selection);
	const interval = intervalFor(selection, frames, window);
	return (
		<section data-strata-investigation="" className={styles.card} aria-label={name}>
			<header>
				<div className={styles.line}>
					<strong>{name}</strong>
					{href ? (
						<a href={href(active?.id)}>{t("open")}</a>
					) : (
						<strong className={styles.example}>{t("example")}</strong>
					)}
				</div>
				<div className={styles.line}>
					<span>{period(window)}</span>
					{href && (
						<span>
							{common.t("frozen")} · {common.t("supplied")}
						</span>
					)}
				</div>
				{frames.truncated && <span className={styles.warning}>{common.t("truncated")}</span>}
			</header>
			{notes.length > 0 && (
				<div className={styles.notes} role="group" aria-label={t("notes")}>
					{notes.map(({ id, note, selection: target, interval: at }, i) => {
						if (i >= 3 && !all && target !== selection) return null;
						return (
							<Button
								key={i}
								hierarchy="tertiary"
								data-strata-note={id ?? String(i + 1)}
								aria-pressed={target === selection}
								className={styles.finding}
								onClick={() => select(target)}
							>
								<span className={styles.words}>
									<time dateTime={new Date(at.from).toISOString()}>
										{clock(at.from).replace(/\.000$/, "")}
									</time>{" "}
									{note}
								</span>
							</Button>
						);
					})}
					{notes.length > 3 && (
						<Button hierarchy="tertiary" aria-expanded={all} onClick={() => expand(!all)}>
							{all ? t("less") : t("moreNotes", notes.length)}
						</Button>
					)}
				</div>
			)}
			<InvestigationPlots
				{...{ window, frames, interval }}
				series={selection.series}
				markers={Array.from(new Set(notes.map((note) => note.interval.from)))}
				choose={(interval, series) => select({ interval, series })}
			/>
			{interval && (
				<div className={styles.line}>
					<span role="status">{period(interval)}</span>
					<Action label={common.t("clear")} onClick={() => select({})}>
						<CloseIcon />
					</Action>
				</div>
			)}
			{(frames.logs.length > 0 || frames.spans.length > 0) && <Records {...{ frames, selection, select }} />}
		</section>
	);
}

// An interval matches by overlap. Once a specific record is picked, only a real trace ID links peers.
function Records({
	frames,
	selection,
	select,
}: {
	frames: Frames;
	selection: Selection;
	select: (selection: Selection) => void;
}) {
	const { t } = useMessages(investigationMessages);
	const common = useMessages(viewMessages);
	const [limit, reveal] = useState(3);
	const { span, rows, interval } = selection;
	const selectedSpan = frames.spans.find((item) => item.id === span);
	const selectedRows = new Set(rows);
	const trace = selectedSpan?.traceId ?? frames.logs.find((item) => selectedRows.has(item.id))?.traceId;
	const logs = frames.logs.filter((row) =>
		interval
			? row.at >= interval.from && row.at < interval.to
			: (!span && !rows) || selectedRows.has(row.id) || (trace && trace === row.traceId),
	);
	const spans = frames.spans.filter((item) =>
		interval
			? item.start < interval.to && (item.start >= interval.from || item.start + item.durationMs > interval.from)
			: (!span && !rows) || span === item.id || trace === item.traceId,
	);
	if (!logs.length && !spans.length) return <span className={styles.line}>{t("noMatches")}</span>;
	return (
		<div className={styles.records}>
			{trace && <strong>{common.t("trace", trace)}</strong>}
			{logs.length > 0 && <span className={styles.line}>{t("logs", logs.length)}</span>}
			{logs.map((row, i) => {
				const selected = selectedRows.has(row.id);
				if (!selected && i >= limit) return null;
				return (
					<Button
						key={row.id}
						hierarchy="tertiary"
						data-strata-log={row.id}
						aria-pressed={selected}
						className={styles.finding}
						onClick={() => select({ rows: [row.id] })}
					>
						<span className={styles.words}>
							<time>{clock(row.at)}</time> <strong data-status={row.severity}>{common.t(row.severity)}</strong> ·{" "}
							{row.service} · {row.message}
						</span>
					</Button>
				);
			})}
			{spans.length > 0 && <span className={styles.line}>{t("spans", spans.length)}</span>}
			{spans.map((item, i) => {
				if (span !== item.id && i >= limit) return null;
				return (
					<Button
						key={item.id}
						hierarchy="tertiary"
						data-strata-span={item.id}
						aria-pressed={span === item.id}
						className={styles.finding}
						onClick={() => select({ span: item.id })}
					>
						<span className={styles.words}>
							<time>{clock(item.start)}</time> <strong data-status={item.status}>{common.t(item.status)}</strong>{" "}
							· {item.name} · {duration(item.durationMs)}
						</span>
					</Button>
				);
			})}
			{(logs.length > limit || spans.length > limit) && (
				<Button hierarchy="tertiary" onClick={() => reveal(limit + 10)}>
					{common.t("more")}
				</Button>
			)}
		</div>
	);
}
