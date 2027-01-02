import { Button, IconButton } from "@earendil-works/elanor-react";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	ExpandMoreIcon,
	SearchField,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { Action } from "./action.tsx";
import type { Scene } from "./board-view.tsx";
import styles from "./board.module.css";
import { Markers } from "./evidence.tsx";
import { logWindow } from "./indices.ts";
import { clock, duration, instant, openRoots } from "./inspection.ts";
import type { LogRow, Panel } from "./model.ts";
import { viewMessages } from "./view-messages.ts";

const PAGE = 50;

// Freeze the live interval on intent, before a pointer release can hit a different row. A hover is not intent.
function intent(scene: Scene) {
	return {
		onPointerDown: () => scene.hold?.(),
		onKeyDown: (event: React.KeyboardEvent) => {
			if (event.key === "Enter" || event.key === " ") scene.hold?.();
		},
	};
}

export function PanelTitle({ panel }: { panel: Panel }) {
	return (
		<div>
			<h3 className={styles.heading}>{panel.title}</h3>
			{panel.description && <p className={styles.secondary}>{panel.description}</p>}
		</div>
	);
}

function Pages({
	total,
	start,
	move,
	events,
}: {
	total: number;
	start: number;
	move: (offset: number) => void;
	events?: { scene: Scene; count: number };
}) {
	const { t } = useMessages(viewMessages);
	if (total <= PAGE) return null;
	const end = Math.min(total, start + (events?.count ?? PAGE));
	const guard = events && intent(events.scene);
	return (
		<div className={styles.line}>
			<Action label={t("prevPage")} {...guard} disabled={!start} onClick={() => move(Math.max(0, start - PAGE))}>
				<ChevronLeftIcon />
			</Action>
			<span role="status">
				{t("page", start + 1, end, total)}
				{events && ` · ${t(end === total ? "olderResults" : "outsidePage", total - events.count)}`}
			</span>
			<Action label={t("nextPage")} {...guard} disabled={end >= total} onClick={() => move(end)}>
				<ChevronRightIcon />
			</Action>
		</div>
	);
}

export function Waterfall({ scene, panel }: { scene: Scene; panel: Panel }) {
	const { t } = useMessages(viewMessages);
	const { capture, focus, update, lights } = scene;
	const { trace } = scene.lookup;
	const { spans } = capture.frames;
	const [term, search] = useState("");
	const [page, setPage] = useState<{ selection?: string; offset: number }>();
	const [shown, setShown] = useState(scene.reveal);
	if (shown !== scene.reveal) {
		setShown(scene.reveal);
		search("");
		setPage(undefined);
	}
	const expanded = focus.expanded ?? openRoots(spans);
	const opened = new Set(expanded);
	const selected = focus.selection.span;
	// A deliberate fold may hide a selection. It must never replace the saved child with its parent.
	const revealed = selected && trace.ancestors(selected).every((id) => opened.has(id)) ? selected : undefined;
	const visible = trace.window(expanded, PAGE, revealed, page?.selection === selected ? page?.offset : undefined);
	const hits = term ? trace.search(term) : [];
	const next = selected ? (hits.indexOf(selected) + 1) % Math.max(1, hits.length) : 0;
	const marks = <Markers scene={scene} panel={panel} match={(choice) => !choice.span} />;
	if (!spans.length)
		return (
			<>
				<PanelTitle panel={panel} />
				{marks}
				<p className={styles.empty}>{t("noSpans")}</p>
			</>
		);
	const start = spans[0].start;
	const scale = Math.max(1, ...spans.map((span) => span.start - start + span.durationMs));
	const toggle = (id: string) => {
		const closing = opened.has(id);
		update({ ...focus, expanded: closing ? expanded.filter((key) => key !== id) : [...expanded, id] });
	};
	const pick = (id: string, jump = false) => {
		scene.cursor.move();
		setPage(jump ? undefined : { selection: id, offset: visible.start });
		const ancestors = trace.ancestors(id);
		const reveal = ancestors.every((parent) => opened.has(parent))
			? focus
			: { ...focus, expanded: [...new Set([...expanded, ...ancestors])] };
		update({ ...reveal, selection: { ...focus.selection, span: id } });
	};
	return (
		<>
			<div className={styles.between}>
				<PanelTitle panel={panel} />
				{marks}
				<span className={styles.time}>{instant(start)} UTC</span>
			</div>
			{spans.length > PAGE && (
				<>
					<SearchField
						placeholder={t("spanSearch")}
						value={term}
						onChange={(value) => {
							scene.hold?.();
							search(value);
						}}
						clearLabel={t("clearQuery")}
						autoFocus={false}
					/>
					{term &&
						(hits.length ? (
							<Button hierarchy="secondary" {...intent(scene)} onClick={() => pick(hits[next], true)}>
								{t("showNext", next + 1, hits.length)}
							</Button>
						) : (
							<span role="status">{t("noHits")}</span>
						))}
				</>
			)}
			<Pages
				start={visible.start}
				total={visible.total}
				move={(offset) => {
					scene.hold?.();
					setPage({ selection: selected, offset });
				}}
			/>
			<div aria-hidden="true" className={styles.ruler}>
				<span>0 ms</span>
				<span>{duration(scale)}</span>
			</div>
			<ul className={styles.records}>
				{visible.rows.map(({ span, depth, parent, open }) => (
					<li
						key={span.id}
						style={{ "--depth": Math.min(depth, 4) } as React.CSSProperties}
						className={styles.record}
						data-selected={selected === span.id || undefined}
						data-match={lights.spanIds.has(span.id) || undefined}
					>
						<div className={styles.indent}>
							{parent && (
								<IconButton
									hierarchy="tertiary"
									{...intent(scene)}
									aria-expanded={open}
									aria-label={t(open ? "collapse" : "expand", span.name)}
									onClick={() => toggle(span.id)}
								>
									{open ? <ExpandMoreIcon /> : <ChevronRightIcon />}
								</IconButton>
							)}
						</div>
						<Button
							hierarchy="tertiary"
							className={styles.pick}
							data-strata-span={span.id}
							aria-description={lights.spanIds.has(span.id) ? t("spanContext") : undefined}
							{...intent(scene)}
							aria-pressed={selected === span.id}
							onClick={() => pick(span.id)}
						>
							<span className={styles.span}>
								<span className={styles.name}>
									{span.name}
									<span className={span.status === "error" ? styles.error : styles.meta}>
										{t(span.status)} · +{duration(span.start - start)}
									</span>
								</span>
								<span className={styles.track} aria-hidden="true">
									<span
										className={styles.bar}
										style={{
											insetInlineStart: `${(100 * (span.start - start)) / scale}%`,
											inlineSize: `${(100 * span.durationMs) / scale}%`,
										}}
									/>
								</span>
								<span className={styles.time}>{duration(span.durationMs)}</span>
							</span>
						</Button>
						<Markers scene={scene} panel={panel} match={(choice) => choice.span === span.id} />
					</li>
				))}
			</ul>
		</>
	);
}

export function LogPanel({ scene, panel }: { scene: Scene; panel: Panel }) {
	const { t } = useMessages(viewMessages);
	const { lights, reveal, preview } = scene;
	const { logs } = scene.lookup;
	const { from } = scene.capture.definition.scope.window;
	const [term, search] = useState("");
	// A frozen jump reveals the evidence. Resuming a moving window only resets paging, not the local query.
	const [shown, setShown] = useState({ reveal, from, logs, left: 0 });
	if (reveal !== shown.reveal || logs !== shown.logs) {
		if (!preview && reveal !== shown.reveal) search("");
		// Compare the two immutable indexes, not search results: editing a filter never expires an event.
		const left = preview && from > shown.from ? shown.logs.rows.filter((row) => row.at < from).length : 0;
		setShown({ reveal, from, logs, left });
	}
	const rows = term ? logs.search(term) : logs.rows;
	const picked = new Set(scene.focus.selection.rows);
	const hidden = term && picked.size ? picked.size - rows.filter((row) => picked.has(row.id)).length : 0;
	const matches = rows.filter((row) => lights.matches.has(row.id));
	const related = rows.filter((row) => lights.related.has(row.id));
	const other = rows.filter((row) => !lights.matches.has(row.id) && !lights.related.has(row.id));
	return (
		<>
			<div className={styles.between}>
				<PanelTitle panel={panel} />
				{preview && (
					<span className={styles.meta} role="status">
						{shown.left > 0 && <span key={from}>{t("leftWindow", shown.left)}</span>}
					</span>
				)}
			</div>
			<Markers scene={scene} panel={panel} match={(choice) => !choice.rows} />
			{(preview || logs.rows.length > 0) && (
				<SearchField
					placeholder={t("logSearch")}
					value={term}
					onChange={search}
					clearLabel={t("clearQuery")}
					autoFocus={false}
				/>
			)}
			{hidden > 0 && (
				<p className={styles.warning} role="status">
					{t("hiddenSelected", hidden)}
				</p>
			)}
			{!rows.length ? (
				<p className={styles.empty} role="status">
					{t(logs.rows.length ? "noHits" : preview ? "emptyWindow" : "noLogs")}
				</p>
			) : lights.grouped ? (
				<>
					<p className={styles.secondary}>{t("matchReason")}</p>
					<Events
						key={`same:${reveal}:${term}`}
						scene={scene}
						panel={panel}
						title={t("matches", matches.length)}
						rows={matches}
					/>
					<Events
						key={`related:${reveal}:${term}`}
						scene={scene}
						panel={panel}
						title={t("related", related.length)}
						rows={related}
					/>
					{other.length > 0 && (
						<Events
							key={`other:${reveal}:${term}`}
							scene={scene}
							panel={panel}
							title={t("others")}
							rows={other}
						/>
					)}
				</>
			) : (
				<Events key={`${reveal}:${term}`} scene={scene} panel={panel} title={t("unlinked")} rows={rows} />
			)}
		</>
	);
}

/** Tail pages count back from the newest result. The partial page belongs at the beginning, not the end. */
function eventPage(rows: readonly LogRow[], picked: ReadonlySet<string>, tail: boolean, offset?: number) {
	// Only selections in this section count as off-page; another section or a search may hide the rest.
	const here = new Set<string>();
	if (picked.size) {
		for (const row of rows) if (picked.has(row.id)) here.add(row.id);
	}
	const targets = [...picked].filter((id) => here.has(id));
	let size = PAGE;
	if (tail) {
		if (offset === undefined || offset >= rows.length) {
			const target = targets.at(-1);
			const index = target ? rows.findIndex((row) => row.id === target) : rows.length - 1;
			const newerPages = Math.floor((rows.length - 1 - index) / PAGE);
			offset = Math.max(0, rows.length - (newerPages + 1) * PAGE);
		}
		if (offset === 0) size = rows.length % PAGE || PAGE;
	}
	const visible = logWindow(rows, size, targets, offset);
	const elsewhere = here.size - visible.rows.filter((row) => picked.has(row.id)).length;
	return { ...visible, elsewhere };
}

function Events({ scene, panel, title, rows }: { scene: Scene; panel: Panel; title: string; rows: readonly LogRow[] }) {
	const { t } = useMessages(viewMessages);
	const { focus, update, lights } = scene;
	const [page, setPage] = useState<{ selection?: string; offset: number }>();
	const selection = focus.selection;
	const picked = new Set(selection.rows);
	const target = selection.rows?.at(-1);
	const visible = eventPage(rows, picked, !!scene.preview, page?.selection === target ? page?.offset : undefined);
	const toggle = (id: string) => {
		const { rows: ids = [], ...others } = selection;
		const next = picked.has(id) ? ids.filter((key) => key !== id) : [...ids, id];
		scene.cursor.move();
		setPage({ selection: next.at(-1), offset: visible.start });
		update({ ...focus, selection: next.length ? { ...others, rows: next } : others });
	};
	return (
		<>
			<h4 className={styles.subheading}>{title}</h4>
			{visible.elsewhere > 0 && (
				<p className={styles.warning} role="status">
					{t("selectedOffPage", visible.elsewhere)}
				</p>
			)}
			<Pages
				start={visible.start}
				total={rows.length}
				events={{ scene, count: visible.rows.length }}
				move={(offset) => {
					scene.hold?.();
					setPage({ selection: target, offset });
				}}
			/>
			<ul className={styles.records}>
				{visible.rows.map((row) => (
					<li
						className={styles.record}
						key={row.id}
						data-match={lights.rowIds.has(row.id) || undefined}
						data-selected={picked.has(row.id) || undefined}
					>
						<Button
							hierarchy="tertiary"
							className={styles.pick}
							data-strata-log={row.id}
							aria-description={lights.rowIds.has(row.id) ? t("overlap") : undefined}
							{...intent(scene)}
							aria-pressed={picked.has(row.id)}
							onClick={() => toggle(row.id)}
						>
							<span className={styles.log}>
								<time
									className={styles.time}
									dateTime={new Date(row.at).toISOString()}
									title={`${instant(row.at)} UTC`}
								>
									{clock(row.at)}
								</time>
								<span data-severity={row.severity}>{t(row.severity)}</span>
								<span>{row.service}</span>
								<span className={styles.message}>{row.message}</span>
							</span>
						</Button>
						<Markers scene={scene} panel={panel} match={(choice) => choice.rows?.[0] === row.id} />
					</li>
				))}
			</ul>
		</>
	);
}
