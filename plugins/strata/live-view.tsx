// A query is an explicit route. This component never mounts on an evidence visit.
import { Button, Checkbox, CopyButton, Input, SkeletonText } from "@earendil-works/elanor-react";
import { isChordError, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	RefreshIcon,
	ErrorLine,
	LinkIcon,
	SheetFrame,
	TitleRow,
	useAction,
	useLinks,
	useLocate,
	useMessages,
	useNames,
	usePublicHref,
	useSheet,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import {
	type ReactNode,
	type ComponentType,
	type RefObject,
	useCallback,
	useId,
	useEffect,
	useRef,
	useState,
} from "react";
import { Action, PlaybackIcon } from "./action.tsx";
import { definitionOf, fields } from "./authoring.ts";
import type { InvestigationProps, Props, Reader, Scene } from "./board-view.tsx";
import styles from "./board.module.css";
import { BoardActions } from "./catalog.tsx";
import { BoardKind, BoardView, type Freeze, type LiveInput } from "./contract.ts";
import { dashboardMessages } from "./dashboard-messages.ts";
import { DashboardEntry } from "./dashboard-view.tsx";
import { useRead } from "./use-read.ts";
import { follow } from "./follow.ts";
import { compactFocus, instant, period } from "./inspection.ts";
import layout from "./layout.module.css";
import { liveMessages } from "./live-messages.ts";
import type { Capture, Definition, Focus } from "./model.ts";
import { PreviewActions } from "./once-view.tsx";
import { validateDefinition } from "./planner.ts";
import { boardRoute, type CaptureSpot, type QuerySpot } from "./route.ts";
import { viewMessages } from "./view-messages.ts";

function QueryLink({ board, spot }: { board: Props; spot: QuerySpot }) {
	const { t } = useMessages(liveMessages);
	const view = useMessages(viewMessages);
	const links = useLinks();
	const publicHref = usePublicHref();
	if (!publicHref) return null;
	const { workspace, thing } = board;
	const href = publicHref(
		links.href(
			{ kind: "thing", workspace, thing },
			{ kind: "view", view: BoardView, piece: boardRoute.format(spot) },
		),
	);
	const label = t(spot.kind === "live" ? "copyLive" : "copyWindow");
	return (
		<CopyButton
			data-strata-query={href}
			icon={<LinkIcon />}
			title={label}
			aria-label={label}
			copiedLabel={view.t("copied")}
			errorLabel={view.t("copyError")}
			value={href}
		/>
	);
}

export function LiveLinks({ board, capture }: { board: Props; capture?: Capture }) {
	const { t } = useMessages(liveMessages);
	const dashboard = useMessages(dashboardMessages);
	const { route, held } = board;
	const spot: QuerySpot = { kind: "live" };
	return (
		<>
			{held.data.manifest.definition.binding && (
				<>
					<Button data-strata-live="" hierarchy="secondary" onClick={() => route.go(spot)}>
						{board.openDashboard ? dashboard.t("synthetic") : t("goLive")}
					</Button>
					<QueryLink board={board} spot={spot} />
				</>
			)}
			{capture?.definition.binding && (
				<>
					<Button
						hierarchy="tertiary"
						data-strata-compare=""
						onClick={() => route.go({ kind: "window", capture: capture.id })}
					>
						{t("repeat")}
					</Button>
					<QueryLink board={board} spot={{ kind: "window", capture: capture.id }} />
				</>
			)}
		</>
	);
}

// Fetch only the selected discussion. No frame reads or queries when browsing earlier conversations.
function ReviewIndex({
	capture,
	version,
	read,
	open,
}: {
	capture: string;
	version: number;
	read: Reader;
	open: (spot: CaptureSpot) => void;
}) {
	const { t } = useMessages(liveMessages);
	const view = useMessages(viewMessages);
	const prefix = useId();
	const { value: review, error, retry } = useRead(read, capture, read.review, version);
	if (error)
		return (
			<div>
				<ErrorLine text={error} />
				<Action label={view.t("retry")} onClick={retry}>
					<RefreshIcon />
				</Action>
			</div>
		);
	if (!review) return <p role="status">{review === null ? view.t("missing") : view.t("loading")}</p>;
	if (!review.anchors.length) return <p>{view.t("noEvidence")}</p>;
	return (
		<div className={styles.stack} data-strata-history-review="">
			{review.anchors.map(({ id, note }, index) => {
				const threads = review.threads.filter((thread) => thread.anchor === id);
				const target = { kind: "capture" as const, capture, anchor: id };
				return (
					<div key={id} className={styles.entry}>
						<Button hierarchy="tertiary" data-strata-history-mark={id} onClick={() => open(target)}>
							{view.t("markTitle", index + 1)}
						</Button>
						{note && (
							<p className={styles.words}>
								<bdi>{note}</bdi>
							</p>
						)}
						{threads.map(({ id: thread, resolved, comments }) => (
							<div className={styles.stack} key={thread}>
								<span>
									{resolved ? view.t("resolved") : t("openThread")} · {t("posts", comments.length)}
								</span>
								<p id={`${prefix}-${thread}`} className={styles.words}>
									<bdi>{comments[0].text}</bdi>
								</p>
								<Button
									hierarchy="secondary"
									aria-describedby={`${prefix}-${thread}`}
									data-strata-history-thread={thread}
									onClick={() => open({ ...target, thread })}
								>
									{t("original")}
								</Button>
							</div>
						))}
					</div>
				);
			})}
		</div>
	);
}

export function History({ board }: { board: Props }) {
	const { t } = useMessages(liveMessages);
	const view = useMessages(viewMessages);
	const sheet = useSheet();
	const { captures } = board.held.data.manifest;
	const prefix = useId();
	const read = board.held.can.read;
	const [expanded, expand] = useState<string>();
	const close = () => {
		expand(undefined);
		sheet.close();
	};
	const open = (spot: CaptureSpot) => {
		close();
		board.route.go(spot);
	};
	if (!captures.length) return null;
	return (
		<>
			<Button hierarchy="tertiary" data-strata-history="" onClick={() => sheet.open("history")}>
				{t("history")} ({captures.length})
			</Button>
			{sheet.isOpen("history") && (
				<SheetFrame title={t("history")} onClose={close}>
					<div className={styles.stack}>
						{captures.toReversed().map((item) => (
							<div className={styles.entry} key={item.id}>
								<Button
									className={layout.history}
									id={`${prefix}-${item.id}`}
									hierarchy="tertiary"
									onClick={() => open({ kind: "capture", capture: item.id })}
								>
									{instant(item.createdAt)} UTC · {t("revision", item.revision)}
								</Button>
								<div className={styles.meta}>
									{item.expiresAt ? view.t("expires", `${instant(item.expiresAt)} UTC`) : view.t("pinned")}
								</div>
								{read && (
									<Button
										aria-describedby={`${prefix}-${item.id}`}
										data-strata-history-expand={item.id}
										hierarchy="tertiary"
										aria-expanded={expanded === item.id}
										onClick={() => expand(expanded === item.id ? undefined : item.id)}
									>
										{t("review")}
									</Button>
								)}
								{read && expanded === item.id && (
									<ReviewIndex read={read} capture={item.id} version={item.reviewVersion} open={open} />
								)}
							</div>
						))}
					</div>
				</SheetFrame>
			)}
		</>
	);
}

/** The draft is local. Only Apply changes the request; editing a field cannot initiate a read. */
function Filters({
	definition,
	input,
	apply,
}: {
	definition: Definition;
	input: LiveInput;
	apply: (next: LiveInput) => void;
}) {
	const { t } = useMessages(liveMessages);
	const view = useMessages(viewMessages);
	const [fixed, setFixed] = useState(!!input.window);
	const [draft, setDraft] = useState(() =>
		fields({
			...definition,
			scope: {
				...definition.scope,
				service: input.service ?? definition.scope.service,
				region: input.region ?? definition.scope.region,
				window: input.window ?? definition.scope.window,
			},
		}),
	);
	const [invalid, setInvalid] = useState(false);
	const base = input.base;
	const field = (id: "service" | "region" | "from" | "to", label: string) => (
		<label>
			{label}
			<Input
				value={draft[id]}
				data-strata-field={id}
				onValueChange={(value) => setDraft({ ...draft, [id]: value })}
			/>
		</label>
	);
	return (
		<form
			className={styles.stack}
			onSubmit={(event) => {
				event.preventDefault();
				const next = fixed
					? definitionOf(draft)
					: { ...definition, scope: { ...definition.scope, service: draft.service, region: draft.region } };
				if (!next || validateDefinition(next)) {
					setInvalid(true);
					return;
				}
				apply({
					base,
					service: draft.service,
					region: draft.region,
					...(fixed ? { window: next.scope.window } : {}),
				});
			}}
		>
			<p className={styles.secondary}>{t("local")}</p>
			<div className={layout.form}>
				{field("service", t("service"))}
				{field("region", t("region"))}
			</div>
			<label className={styles.line}>
				<Checkbox.Root checked={fixed} onCheckedChange={setFixed}>
					<Checkbox.Indicator />
				</Checkbox.Root>
				{t("fixed")}
			</label>
			{fixed && (
				<div className={layout.form}>
					{field("from", view.t("from"))}
					{definition.binding?.template === "signals.v1" && field("to", view.t("to"))}
				</div>
			)}
			{invalid && <ErrorLine text={t("invalid")} />}
			<div className={styles.line}>
				<Button type="submit" data-strata-apply="">
					{t("apply")}
				</Button>
				<Button hierarchy="tertiary" type="button" onClick={() => apply({ base })}>
					{t("reset")}
				</Button>
			</div>
		</form>
	);
}

function Comparison({ original, capture }: { original: Capture; capture: Capture }) {
	const { t } = useMessages(liveMessages);
	const existing = new Set(original.frames.logs.map((row) => row.id));
	const added = capture.frames.logs.filter((row) => !existing.has(row.id));
	return (
		<div className={styles.stack} data-strata-comparison="">
			<p className={styles.secondary}>{t("originalHelp")}</p>
			<div className={layout.compare}>
				{[original, capture].map(({ frames, definition }, i) => (
					<div key={i}>
						<strong>{t(i ? "current" : "frozen")}</strong>
						<p className={layout.note}>
							{t(
								"info",
								frames.version,
								(frames.blocks?.length ?? frames.series.length) + (definition.transforms?.length ?? 0),
								frames.spans.length,
								frames.logs.length,
							)}
						</p>
					</div>
				))}
			</div>
			<span>{t("changes", added.length)}</span>
			{added.slice(0, 5).map((row) => (
				<span className={styles.detail} key={row.id}>
					{instant(row.at)} UTC · {row.message}
				</span>
			))}
		</div>
	);
}

export interface Preview {
	header: ReactNode;
	hold: () => void;
	generation: number;
}
interface FeedProps {
	board: Props;
	read: Reader;
	original?: Capture;
	Content: ComponentType<InvestigationProps>;
}

const empty: InvestigationProps["review"] = { anchors: [], threads: [] };

// useAction tracks pending state. Isolate the timer and its calls so an unchanged receipt never rebuilds a chart.
function Refresh({
	root,
	read,
	known,
	checked,
	blocked,
	input,
	everyMs,
	setCapture,
	setError,
	attempt,
}: {
	root: RefObject<HTMLDivElement | null>;
	read: Reader;
	known: RefObject<string | undefined>;
	checked: RefObject<number>;
	blocked: RefObject<boolean>;
	input: LiveInput;
	everyMs?: number;
	setCapture: (capture?: Capture) => void;
	setError: (error?: string) => void;
	attempt: number;
}) {
	const { overlap } = useAction(read);
	useEffect(() => {
		if (!root.current) return;
		return follow(root.current, everyMs, async (signal) => {
			const result = await overlap(async (ctx) => {
				try {
					return await read.poll(
						{ ...input, ...(known.current ? { known: known.current } : {}) },
						withAbortSignal(signal, ctx),
					);
				} catch (reason) {
					if (!signal.aborted && isChordError(reason, "forbidden")) {
						known.current = undefined;
						setCapture(undefined);
					}
					throw reason;
				}
			});
			if (signal.aborted || blocked.current) return;
			if (result.kind === "failed") {
				setError(result.error);
				return;
			}
			checked.current = Date.now();
			setError(undefined);
			if (result.value.snapshot) {
				known.current = result.value.id;
				setCapture(result.value.snapshot);
			}
		});
	}, [root, read, known, checked, blocked, overlap, input, everyMs, setCapture, setError, attempt]);
	return null;
}

// A successful check can return an older cached version. Show its creation time separately; the
// relative age is the time since this reader's last success, even on an unchanged response.
function Age({ checked, created }: { checked: RefObject<number>; created: number }) {
	const { t } = useMessages(liveMessages);
	const [{ age, last }, setAge] = useState(() => ({ age: 0, last: checked.current }));
	useEffect(() => {
		const update = () => {
			const last = checked.current;
			setAge({ last, age: Math.max(0, Math.floor((Date.now() - last) / 1000)) });
		};
		update();
		const id = setInterval(update, 1000);
		return () => clearInterval(id);
	}, [checked, created]);
	return (
		<span>
			<time data-strata-checked="" dateTime={new Date(last).toISOString()}>
				{t("age", age)}
			</time>{" "}
			· <time dateTime={new Date(created).toISOString()}>{t("produced", instant(created))}</time>
		</span>
	);
}

/** The outer key is the board, revision and original (if any). A held version never advances under a selection. */
export function Feed({ board, read, original, Content }: FeedProps) {
	const { t } = useMessages(liveMessages);
	const view = useMessages(viewMessages);
	const { definition, revision } = board.held.data.manifest;
	const root = useRef<HTMLDivElement>(null);
	const [input, setInput] = useState<LiveInput>(() => ({
		base: revision,
		...(original ? { original: original.id } : {}),
	}));
	const [capture, setCapture] = useState<Capture>();
	const [generation, reset] = useState(0);
	const [attempt, retry] = useState(0);
	const [error, setError] = useState<string>();
	const [paused, pause] = useState(false);
	const [filters, edit] = useState(false);
	const blocked = useRef(false);
	const hold = useCallback(() => {
		blocked.current = true;
		pause(true);
	}, []);
	const known = useRef<string>(undefined);
	const checked = useRef(0);
	const fixed = !!(input.original || input.window);
	const everyMs = fixed ? undefined : Math.min(60_000, definition.scope.stepMs);
	const resume = () => {
		blocked.current = false;
		reset((n) => n + 1);
		pause(false);
		retry((n) => n + 1);
	};
	const apply = (next: LiveInput) => {
		edit(false);
		setInput(next);
		setCapture(undefined);
		known.current = undefined;
		setError(undefined);
		resume();
	};
	const problem = error && (
		<div role="status">
			<ErrorLine text={error} />
			{capture && <p className={styles.warning}>{t("stale")}</p>}
		</div>
	);
	const actions = (
		<div className={styles.line}>
			<DashboardEntry open={board.openDashboard} advanced={board.advancedDashboard} />
			{!fixed && (
				<Action label={t(paused ? "resume" : "hold")} data-strata-hold="" onClick={paused ? resume : hold}>
					<PlaybackIcon paused={paused} />
				</Action>
			)}
			{(fixed || error) && (
				<Action label={t("retry")} data-strata-refresh="" onClick={resume}>
					<RefreshIcon />
				</Action>
			)}
			{!original && (
				<>
					<Button
						data-strata-filters=""
						hierarchy="tertiary"
						aria-expanded={filters}
						onClick={() => edit(!filters)}
					>
						{t("filters")}
					</Button>
					<QueryLink board={board} spot={{ kind: "live" }} />
				</>
			)}
			{original && (
				<>
					<Button
						data-strata-original=""
						hierarchy="secondary"
						onClick={() => board.route.go({ kind: "capture", capture: original.id })}
					>
						{t("original")}
					</Button>
					<QueryLink board={board} spot={{ kind: "window", capture: original.id }} />
				</>
			)}
			<History board={board} />
			{capture && <PreviewActions board={board} hold={fixed ? undefined : hold} />}
			<BoardActions {...board} />
		</div>
	);
	const form = filters && <Filters definition={definition} input={input} apply={apply} />;
	const header = capture && (
		<header className={styles.header}>
			<TitleRow
				level={2}
				name={`${capture.definition.scope.service} · ${capture.definition.scope.region}`}
				actions={
					<strong data-strata-mode={fixed ? "fixed" : paused ? "paused" : "live"}>
						{t(fixed ? "window" : paused ? "paused" : "live")}
					</strong>
				}
			/>
			<div className={styles.line}>
				<span className={styles.time}>{period(capture.definition.scope.window)}</span>
				{view.t("synthetic")} · {capture.frames.version}
			</div>
			<div className={styles.meta}>
				<Age checked={checked} created={capture.createdAt} />
				<span>{t("step", capture.definition.scope.stepMs / 1000)}</span>
				{everyMs && !paused && <span>{t("cadence", everyMs / 1000)}</span>}
				<span>{view.t("coverage", period(capture.frames.coverage))}</span>
			</div>
			{capture.frames.truncated && <p className={styles.warning}>{view.t("truncated")}</p>}
			{problem}
			{actions}
			{form}
			{original && <Comparison original={original} capture={capture} />}
		</header>
	);
	return (
		<div className={layout.frame} ref={root} data-strata-feed="">
			{!paused && (
				<Refresh {...{ root, read, known, checked, blocked, input, everyMs, setCapture, setError, attempt }} />
			)}
			{capture ? (
				<Content {...board} capture={capture} review={empty} preview={{ header, hold, generation }} />
			) : (
				<div className={`${styles.scroller} ${layout.pending}`} data-strata-loading="">
					{problem ?? (
						<p role="status">
							{t("loading")}
							<SkeletonText lines={4} />
						</p>
					)}
					{actions}
					{form}
				</div>
			)}
		</div>
	);
}

function selected(focus: Focus) {
	const { interval, series, span, rows } = focus.selection;
	return !!(interval || series || span || rows?.length);
}

export function SavePreview({ scene }: { scene: Scene }) {
	const { t } = useMessages(liveMessages);
	const { held, capture } = scene;
	const focus = compactFocus(scene.focus, capture.frames.spans);
	const { interval, series, span, rows } = focus.selection;
	const over = (focus.expanded?.length ?? 0) > 100 || (rows?.length ?? 0) > 100;
	const view = useMessages(viewMessages);
	const sheet = useSheet();
	const [draft, setDraft] = useState<Freeze>();
	return (
		<div className={styles.trayContent}>
			<strong>{t("temporary")}</strong>
			{interval && <span>{period(interval)}</span>}
			<span>
				{selected(focus) ? t("selection", Number(!!series), Number(!!span), rows?.length ?? 0) : t("select")}
			</span>
			{over && <p className={styles.warning}>{view.t("limit")}</p>}
			{held.can.discuss ? (
				<Button
					data-strata-freeze=""
					disabled={over}
					onClick={() => {
						scene.hold?.();
						// Reopening after a lost receipt must not create a second mark for the same payload.
						const mark = selected(focus) ? { focus } : undefined;
						if (draft?.id !== capture.id || JSON.stringify(draft.mark) !== JSON.stringify(mark)) {
							setDraft({ id: capture.id, ...(mark && { mark }), request: crypto.randomUUID() });
						}
						sheet.open("freeze");
					}}
				>
					{t("freeze")}
				</Button>
			) : (
				<span>{view.t("readOnly")}</span>
			)}
			{sheet.isOpen("freeze") && draft && (
				<SheetFrame onClose={sheet.close} title={t("freeze")}>
					<ConfirmFreeze {...{ scene, draft, close: sheet.close }} />
				</SheetFrame>
			)}
		</div>
	);
}

/** Resolve the board's owning workspace, not just the descendant through which it was opened. */
function ConfirmFreeze({ scene, draft, close }: { scene: Scene; draft: Freeze; close: () => void }) {
	const { workspace, thing, route, held, capture } = scene;
	const { t } = useMessages(liveMessages);
	const places = useLocate({ kind: "thing", workspace, thing });
	const names = useNames();
	const boards = useThings(workspace, { kind: BoardKind });
	const discuss = held.can.discuss;
	const action = useAction(discuss);
	const current = useRef(false);
	useEffect(() => {
		current.current = true;
		return () => {
			current.current = false;
		};
	}, []);
	const row = boards.kind === "ready" ? boards.rows.find((item) => item.thing === thing) : undefined;
	const home =
		places.kind === "ready" && row
			? places.path.find((place) => place.workspace === (row.from ?? workspace))
			: undefined;
	if (boards.kind === "failed" || places.kind === "failed")
		return (
			<ErrorLine
				text={boards.kind === "failed" ? boards.error : places.kind === "failed" ? places.error : undefined}
			/>
		);
	if (!home || !row || !discuss || draft.id !== capture.id)
		return (
			<span role="status">
				{t(boards.kind === "loading" || places.kind === "loading" ? "loading" : "unavailable")}
			</span>
		);
	const save = async () => {
		const receipt = await action.run((ctx) => discuss.freeze(draft, ctx));
		if (!current.current || receipt.kind !== "done") return;
		close();
		route.go({ kind: "capture", capture: receipt.value.id, anchor: receipt.value.anchor });
	};
	return (
		<div className={styles.stack}>
			<p className={layout.note}>
				{t("warning", `${names.place(home.kind, home.name)} › ${names.thing(row.kind, row.name)}`)}
			</p>
			<span>{period(capture.definition.scope.window)}</span>
			<span>
				{t(
					"info",
					capture.frames.version,
					capture.frames.blocks?.length ?? capture.frames.series.length,
					capture.frames.spans.length,
					capture.frames.logs.length,
				)}
			</span>
			<ErrorLine text={action.error} />
			<div className={styles.line}>
				<Button data-strata-confirm="" pending={action.pending} onClick={save}>
					{t("confirm")}
				</Button>
				<Button hierarchy="tertiary" onClick={close} disabled={action.pending}>
					{t("cancel")}
				</Button>
			</div>
		</div>
	);
}
