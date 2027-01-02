// Evidence routes never contain private dashboard configuration, values or approvals.
import { IconButton, Button, SkeletonText } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useRead } from "./use-read.ts";
import {
	ChevronRightIcon,
	ExpandMoreIcon,
	ConfirmPopover,
	ErrorLine,
	locatedThing,
	type ThingViewProps,
	TitleRow,
	useAction,
	useLocate,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./board.module.css";
import { seriesOf } from "./columns.ts";
import { transformed } from "./transforms.ts";
import { BoardActions } from "./catalog.tsx";
import type { BoardKind } from "./contract.ts";
import { dashboardMessages } from "./dashboard-messages.ts";
import { useDashboardSession } from "./dashboard-proposal.ts";
import { Dashboard, DashboardEntry, SessionDashboard } from "./dashboard-view.tsx";
import { McpPreview } from "./mcp-view.tsx";
import { type Engine, jsEngine, loadEngine } from "./engine.ts";
import { EvidenceLink, ReviewPanel, Tray } from "./evidence.tsx";
import { expansion, highlights, indexFrames, instant, period, sceneTarget } from "./inspection.ts";
import type { Anchor, Capture, Focus, Manifest, Review } from "./model.ts";
import { Feed, History, LiveLinks, type Preview, SavePreview } from "./live-view.tsx";
import { liveMessages } from "./live-messages.ts";
import layout from "./layout.module.css";
import { type PlotCursor, plotCursor } from "./plot.ts";
import { PreviewActions } from "./once-view.tsx";
import { PanelGroups } from "./panel-groups.tsx";
import { LogPanel, Waterfall } from "./panels.tsx";
import { ProjectDashboard, InSession } from "./project-dashboard.tsx";
import type { BoardSpot, CaptureSpot } from "./route.ts";
import { Trend } from "./trend.tsx";
import { viewMessages } from "./view-messages.ts";

export const BOARD_READ = ["manifest"] as const;
export type Props = ThingViewProps<typeof BoardKind, typeof BOARD_READ, BoardSpot> & {
	openDashboard?: () => void;
	advancedDashboard?: boolean;
	sessionDashboard?: typeof SessionDashboard;
};
export type Reader = NonNullable<Props["held"]["can"]["read"]>;
type Metadata = Manifest["captures"][number];

type Visit = { key: string } & ({ mode: "auto"; target: SessionId } | { mode: "manual" | "evidence" | "retry" });

export function Board(board: Props) {
	const { workspace, thing, held, route } = board;
	const { t } = useMessages(dashboardMessages);
	const location = useLocate({ kind: "thing", workspace, thing });
	const row = locatedThing(location);
	const kind = location.kind === "ready" ? location.path.at(-1)?.kind : undefined;
	const session = kind === SessionWorkspace.name;
	const project = kind === Project.name;
	const home = row?.from ?? workspace;
	const can = route.value.kind !== "invalid" && held.can.read && held.can.edit && held.can.previewOnce;
	const access = can && row?.letIn && row.available && (session || project) ? can : undefined;
	const base = held.data.manifest.revision;
	const key = JSON.stringify([workspace, thing, base, home, route.value]);
	const [selected, select] = useState<Visit>();
	const visit = selected?.key === key && access ? selected : undefined;
	if (selected && !visit) select(undefined);
	const latest = route.value.kind === "latest";
	const hint = useDashboardSession({ board, base, home, access, latest, watch: !visit || visit.mode === "evidence" });
	const keepEvidence = () => select({ key, mode: "evidence" });
	const onBack = () => {
		keepEvidence();
		hint.refresh();
	};
	const open = () => {
		if (hint.target) select({ key, mode: "auto", target: hint.target });
		else if (hint.failed) {
			hint.refresh();
			select({ key, mode: "retry" });
		} else select({ key, mode: "manual" });
	};
	// Never default a citation, frozen capture or user-selected evidence view to a private visit.
	// A late hint may take over only the untouched empty route. Pin a visit to its original hold.
	if ((latest && !visit && can) || visit?.mode === "retry") {
		if (location.kind === "loading" || hint.initial || (visit && hint.pending))
			return <p role="status">{t("loading")}</p>;
		if (access && hint.target) {
			select({ key, mode: "auto", target: hint.target });
			return null;
		}
		if (visit?.mode === "retry" || hint.failed)
			return (
				<div className={styles.empty}>
					<p role="alert">{t("loadError")}</p>
					<Button onClick={hint.refresh} disabled={hint.pending}>
						{t("load")}
					</Button>
					<Button onClick={onBack}>{t("back")}</Button>
				</div>
			);
	}
	if (access && visit?.mode === "auto") {
		if (visit.target !== workspace)
			return <InSession key={key} {...{ board, home, onBack }} workspace={visit.target} />;
		const Direct = board.sessionDashboard ?? SessionDashboard;
		return <Direct key={key} {...{ board, home, base, access, onBack }} autoRoute />;
	}
	if (access && visit?.mode === "manual") {
		if (project) return <ProjectDashboard key={key} {...{ board, home, onBack }} />;
		return (
			<Dashboard
				key={key}
				{...{ board, base, access, onBack }}
				legacy={<McpPreview {...{ board, base, access }} />}
			/>
		);
	}
	const protect = latest && !visit && access ? keepEvidence : undefined;
	return (
		<div
			style={{ display: "contents" }}
			onPointerDownCapture={protect}
			onKeyDownCapture={protect}
			onInputCapture={protect}
		>
			<Evidence
				{...board}
				advancedDashboard={!hint.target && !hint.failed}
				openDashboard={access && !hint.initial ? open : undefined}
			/>
		</div>
	);
}

function Evidence(props: Props) {
	const { t } = useMessages(viewMessages);
	const { held, route } = props;
	const { manifest } = held.data;
	const spot = route.value;
	const { latest, definition, revision } = manifest;
	const automatic = definition.binding && (manifest.dashboard || !latest);
	// Resolve only the empty piece. A new shared capture can never displace a selected one.
	useEffect(() => {
		// Keep an unconfigured dashboard’s empty route eligible for a later private setup.
		if (spot.kind !== "latest" || props.openDashboard) return;
		if (automatic) route.replace({ kind: "live" });
		else if (latest) route.replace({ kind: "capture", capture: latest });
	}, [automatic, latest, route, spot.kind, props.openDashboard]);
	const read = held.can.read;
	const engine = useEngine();
	if (!read || spot.kind === "invalid") return <Unavailable {...props} />;
	if (spot.kind === "latest" && !latest && !automatic)
		return (
			<div className={styles.empty}>
				<p>{t("noCapture")}</p>
				<DashboardEntry open={props.openDashboard} advanced={props.advancedDashboard} />
				<PreviewActions board={props} />
				<BoardActions {...props} />
			</div>
		);
	const dashboard = (original?: Capture) => (
		<Feed
			key={`${props.thing}:${revision}:${original?.id ?? "live"}`}
			board={props}
			read={read}
			original={original}
			Content={Investigation}
			engine={engine}
		/>
	);
	if (spot.kind === "live" || (spot.kind === "latest" && automatic))
		return definition.binding ? dashboard() : <Unavailable {...props} />;
	const id = spot.kind === "capture" || spot.kind === "window" ? spot.capture : latest;
	const meta = manifest.captures.find((item) => item.id === id);
	if (!meta) return <Unavailable {...props} />;
	if (spot.kind === "window") return <Repeat key={meta.id} {...props} meta={meta} read={read} dashboard={dashboard} />;
	return <Load key={meta.id} {...props} read={read} meta={meta} engine={engine} />;
}

/** The original on a window route supplies a comparison, not permission to requery a missing source. */
function Repeat({
	meta,
	read,
	dashboard,
	...props
}: Props & { meta: Metadata; read: Reader; dashboard: (original: Capture) => React.ReactNode }) {
	const { t } = useMessages(viewMessages);
	const { value, error, retry } = useRead(read, meta.id, read.capture);
	const expired = useExpired(meta.expiresAt);
	if (error)
		return (
			<div className={styles.line}>
				<ErrorLine text={error} />
				<Button onClick={retry}>{t("retry")}</Button>
			</div>
		);
	if (value === undefined) return <p role="status">{t("loading")}</p>;
	if (!value?.definition.binding || value.id !== meta.id || expired) return <Unavailable {...props} />;
	return dashboard(value);
}

function useEngine() {
	const [engine, setEngine] = useState(jsEngine);
	useEffect(() => {
		const controller = new AbortController();
		void loadEngine(controller.signal).then((next) => {
			if (!controller.signal.aborted) setEngine(next);
		});
		return () => controller.abort();
	}, []);
	return engine;
}

function Unavailable(props: Props) {
	const { t } = useMessages(viewMessages);
	return (
		<div data-strata-unavailable="" className={styles.empty}>
			<p role="status">{t("missing")}</p>
			<DashboardEntry open={props.openDashboard} advanced={props.advancedDashboard} />
			<BoardActions {...props} />
		</div>
	);
}

function useExpired(expiresAt: Metadata["expiresAt"]) {
	const [expired, setExpired] = useState<number | undefined>(() =>
		expiresAt !== null && expiresAt <= Date.now() ? expiresAt : undefined,
	);
	useEffect(() => {
		if (expiresAt === null) return;
		const timer = setTimeout(() => setExpired(expiresAt), Math.max(0, expiresAt - Date.now()));
		return () => clearTimeout(timer);
	}, [expiresAt]);
	return expiresAt === expired;
}

function Load({ read, meta, engine, ...props }: Props & { read: Reader; meta: Metadata; engine: Engine }) {
	const { t } = useMessages(viewMessages);
	const { id, expiresAt, reviewVersion } = meta;
	const expired = useExpired(expiresAt);
	const data = useRead(read, id, read.capture);
	const discussion = useRead(read, id, read.review, reviewVersion);
	const { value: capture } = data;
	const { value: review } = discussion;
	const spot = props.route.value;
	if (expired || capture === null || review === null || (capture && capture.id !== id))
		return <Unavailable {...props} />;
	const loading = (
		<div className={styles.empty} role="status">
			{t("loading")}
			<SkeletonText lines={5} />
		</div>
	);
	const failed = data.error ? data : discussion.error ? discussion : undefined;
	const failure = failed && (
		<div className={styles.line}>
			<ErrorLine text={failed.error} />
			<Button onClick={failed.retry}>{t("retry")}</Button>
		</div>
	);
	if (!capture || !review) return failure ?? loading;
	const { anchor, thread, comment } = spot.kind === "capture" ? spot : {};
	const active = review.anchors.find((mark) => mark.id === anchor);
	if (
		(anchor && !active) ||
		(thread &&
			!review.threads.some(
				(item) =>
					item.id === thread &&
					item.anchor === anchor &&
					(!comment || item.comments.some((c) => c.id === comment)),
			))
	) {
		return failure ?? (discussion.version === reviewVersion ? <Unavailable {...props} /> : loading);
	}
	return (
		<>
			{failure}
			<Investigation {...props} {...{ meta, capture, review, active, engine }} />
		</>
	);
}

export type InvestigationProps = Props & {
	meta?: Metadata;
	preview?: Preview;
	capture: Capture;
	review: Review;
	active?: Anchor;
	engine: Engine;
};
export type Scene = InvestigationProps & {
	/** Reset unfinished gestures and local searches on explicit restore/resume, never on discussion updates. */
	reveal: number;
	cursor: PlotCursor;
	lookup: ReturnType<typeof indexFrames>;
	hold?: () => void;
	focus: Focus;
	update: (focus: Focus) => void;
	open: (id: string, thread?: string) => void;
	close: () => void;
	lights: ReturnType<typeof highlights>;
};

function Investigation(props: InvestigationProps) {
	const { active, review, route, engine, preview } = props;
	// Only transforms need expanded series. Plain plots read compact blocks directly.
	const capture = useMemo(() => {
		const { frames, definition } = props.capture;
		if (!definition.transforms) return props.capture;
		const { blocks: _, ...metadata } = frames;
		return {
			...props.capture,
			frames: { ...metadata, series: transformed(seriesOf(frames), definition.transforms) },
		};
	}, [props.capture]);
	const [cursor] = useState(plotCursor);
	const [reveal, revealAgain] = useState(0);
	const { t: label } = useMessages(liveMessages);
	const { frames, definition } = capture;
	const { t } = useMessages(viewMessages);
	const [focus, update] = useState<Focus>(() =>
		active?.focus.selection.span
			? { ...active.focus, expanded: expansion(active.focus, frames.spans) }
			: (active?.focus ?? { selection: {} }),
	);
	const spot = route.value;
	const thread = spot.kind === "capture" ? spot.thread : undefined;
	const comment = spot.kind === "capture" ? spot.comment : undefined;
	const destination = `${active?.id ?? ""}/${thread ?? ""}/${comment ?? ""}/${preview?.generation ?? 0}`;
	const [folded, fold] = useState(() => new Set(definition.panels.filter((p) => p.collapsed).map((p) => p.id)));
	const [alone, isolate] = useState<string>();
	const target = active && sceneTarget(definition, active.focus);
	const [shown, setShown] = useState(destination);
	const origin = useRef<HTMLElement | null>(null);
	const root = useRef<HTMLDivElement>(null);
	const jump = (anchor: Anchor) => {
		revealAgain((value) => value + 1);
		const next = anchor.focus;
		update(next.selection.span ? { ...next, expanded: expansion(next, frames.spans) } : next);
	};
	// A review update keeps the current zoom and selection. Only an actual navigation restores a mark.
	if (shown !== destination) {
		setShown(destination);
		if (active) {
			jump(active);
			isolate(undefined);
		} else if (preview) {
			revealAgain((value) => value + 1);
			update({ selection: {} });
		}
	}
	useEffect(() => {
		cursor.move();
	}, [cursor, destination, reveal]);
	const open = (anchor: string, target?: string) => {
		isolate(undefined);
		const element = document.activeElement;
		if (element instanceof HTMLElement && root.current?.contains(element) && !element.closest("[data-strata-review]"))
			origin.current = element;
		if (active && active.id === anchor && target === thread) {
			jump(active);
			root.current?.querySelector<HTMLElement>("[data-strata-review]")?.focus();
		} else route.go({ kind: "capture", capture: capture.id, anchor, thread: target });
	};
	const close = () => {
		route.go({ kind: "capture", capture: capture.id });
		if (origin.current?.isConnected) origin.current.focus();
		else root.current?.focus();
	};
	const lookup = useMemo(() => indexFrames(frames), [frames]);
	const lights = useMemo(() => highlights(engine, capture, focus.selection), [engine, capture, focus.selection]);
	const scene: Scene = {
		...props,
		reveal,
		capture,
		lookup,
		cursor,
		focus,
		lights,
		open,
		close,
		update,
		hold: preview?.hold,
	};
	return (
		<div
			ref={root}
			className={styles.board}
			tabIndex={-1}
			data-strata-engine={engine.kind}
			data-strata-capture={preview ? undefined : capture.id}
			data-strata-preview={preview ? capture.id : undefined}
		>
			<div className={styles.scroller} data-selectable="">
				{preview ? preview.header : props.meta && <Header {...props} meta={props.meta} />}
				<PanelGroups definition={definition} alone={alone}>
					{(panel) => {
						const reviewing = !!active && panel.id === target;
						const closed = !reviewing && !alone && folded.has(panel.id);
						const toggle = () =>
							fold((current) => {
								const next = new Set(current);
								if (closed) next.delete(panel.id);
								else next.add(panel.id);
								return next;
							});
						return (
							<section
								key={panel.id}
								data-strata-panel={panel.id}
								aria-label={panel.title}
								className={styles.panel}
								data-width={alone ? "full" : (panel.width ?? "full")}
							>
								<div className={layout.controls}>
									{closed && <strong>{panel.title}</strong>}
									{definition.panels.length > 1 && (
										<Button
											hierarchy="tertiary"
											aria-label={alone ? label("restore") : label("focus", panel.title)}
											data-strata-focus={panel.id}
											onClick={() => isolate(alone ? undefined : panel.id)}
										>
											{alone ? label("restore") : label("focusHere")}
										</Button>
									)}
									{!alone && !reviewing && (
										<IconButton
											hierarchy="tertiary"
											aria-expanded={!closed}
											aria-label={label(closed ? "expand" : "fold", panel.title)}
											onClick={toggle}
										>
											{closed ? <ChevronRightIcon /> : <ExpandMoreIcon />}
										</IconButton>
									)}
								</div>
								{!closed && <Display scene={scene} panel={panel} />}
								{active && reviewing && (
									<ReviewPanel key={destination} {...{ scene, active, thread, comment }} />
								)}
							</section>
						);
					}}
				</PanelGroups>
			</div>
			<aside aria-label={t("evidence", review.anchors.length)} className={styles.tray} data-strata-evidence="">
				{preview ? <SavePreview scene={scene} /> : <Tray scene={scene} />}
			</aside>
		</div>
	);
}

function Display({ scene, panel }: { scene: Scene; panel: Capture["definition"]["panels"][number] }) {
	const { engine, capture, focus, hold } = scene;
	const lights = useMemo(
		() => highlights(engine, capture, focus.selection, panel.id, focus.panel),
		[engine, capture, focus.selection, panel.id, focus.panel],
	);
	const here: Scene = {
		...scene,
		lights,
		update(next) {
			hold?.();
			scene.update({ ...next, panel: panel.id });
		},
	};
	if (panel.kind === "plot") return <Trend scene={here} panel={panel} />;
	return panel.kind === "waterfall" ? (
		<Waterfall scene={here} panel={panel} />
	) : (
		<LogPanel scene={here} panel={panel} />
	);
}

function Header(props: InvestigationProps & { meta: Metadata }) {
	const { capture, meta, held, route } = props;
	const { definition, frames } = capture;
	const { service, region, window } = definition.scope;
	const { manifest } = held.data;
	const { t } = useMessages(viewMessages);
	const previous = manifest.captures[manifest.captures.findIndex((item) => item.id === capture.id) - 1];
	const pin = useAction(held);
	const edit = held.can.edit;
	const picked: CaptureSpot = { kind: "capture", capture: capture.id };
	const expiry = meta.expiresAt;
	const covered = frames.coverage.from === window.from && frames.coverage.to === window.to;
	return (
		<header className={styles.header}>
			<TitleRow
				level={2}
				name={`${service} · ${region}`}
				actions={
					<div className={styles.line}>
						<DashboardEntry open={props.openDashboard} advanced={props.advancedDashboard} />
						<strong>{t("frozen")}</strong>
						<EvidenceLink board={props} spot={picked} />
					</div>
				}
			/>
			<div className={styles.line}>
				<span className={styles.time}>{period(window)}</span>
				<span>
					{t(definition.binding ? "synthetic" : "supplied")} · {frames.version}
				</span>
			</div>
			<div className={styles.meta}>
				<span>{t("captured", `${instant(capture.createdAt)} UTC`)}</span>
				<span>{expiry ? t("expires", `${instant(expiry)} UTC`) : t("pinned")}</span>
				<span>
					{t("readers")}
					{!held.can.discuss && ` · ${t("readOnly")}`}
				</span>
			</div>
			{!covered && <p className={styles.warning}>{t("coverage", period(frames.coverage))}</p>}
			{frames.truncated && <p className={styles.warning}>{t("truncated")}</p>}
			<div className={styles.line}>
				{edit &&
					(expiry === null ? (
						<ConfirmPopover
							trigger={
								<Button hierarchy="tertiary" data-strata-pin="">
									{t("unpin")}
								</Button>
							}
							title={t("unpin")}
							text={t("expireNow")}
							act={t("unpin")}
							onConfirm={async (ctx) => {
								await edit.pin({ capture: capture.id, pinned: false }, ctx);
							}}
						/>
					) : (
						<Button
							data-strata-pin=""
							hierarchy="tertiary"
							pending={pin.pending}
							onClick={() => pin.run((ctx) => edit.pin({ capture: capture.id, pinned: true }, ctx))}
						>
							{t("pin")}
						</Button>
					))}
				{previous && (
					<Button
						hierarchy="tertiary"
						data-strata-previous=""
						onClick={() => route.go({ kind: "capture", capture: previous.id })}
					>
						{t("previous")}
					</Button>
				)}
				{manifest.latest && manifest.latest !== meta.id && (
					<Button hierarchy="secondary" onClick={() => route.go({ kind: "capture", capture: manifest.latest! })}>
						{t("openLatest")}
					</Button>
				)}
				<LiveLinks board={props} capture={capture} />
				<History board={props} />
				<Rerun {...props} />
				<PreviewActions board={props} />
				<BoardActions {...props} />
			</div>
			<ErrorLine text={pin.error} />
		</header>
	);
}

function Rerun({ held, route, capture }: InvestigationProps) {
	const { revision } = capture;
	const { t } = useMessages(viewMessages);
	const { manifest } = held.data;
	const edit = held.can.edit;
	const action = useAction(edit);
	const here = useRef(false);
	useEffect(() => {
		here.current = true;
		return () => {
			here.current = false;
		};
	}, []);
	// Rerun accepts *only* the saved defaults. A frozen live override needs its original recipe (Compare).
	const saved = manifest.definition.scope;
	const scope = capture.definition.scope;
	if (
		!edit ||
		!capture.definition.binding ||
		!manifest.definition.binding ||
		revision !== manifest.revision ||
		saved.window.from !== scope.window.from ||
		saved.window.to !== scope.window.to ||
		saved.service !== scope.service ||
		saved.region !== scope.region ||
		saved.stepMs !== scope.stepMs
	)
		return null;
	const run = async () => {
		const result = await action.run((ctx) => edit.rerun({ base: revision }, ctx));
		if (result.kind === "done" && here.current) route.go({ kind: "capture", capture: result.value.id });
	};
	return (
		<>
			<Button
				data-strata-rerun=""
				hierarchy="secondary"
				pending={action.pending}
				onClick={run}
				title={t("rerunHelp")}
			>
				{t("rerun")}
			</Button>
			<ErrorLine text={action.error} />
		</>
	);
}
