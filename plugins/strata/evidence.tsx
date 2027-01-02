// The tray lists shared marks, not private drafts. Only a deliberate post writes words to the board.
import { Button, Checkbox, CopyButton, TextArea } from "@earendil-works/elanor-react";
import { arr, obj, type Static, str } from "@earendil-works/pi-roam/v1";
import {
	CloseIcon,
	ErrorLine,
	LinkIcon,
	plugin,
	SheetFrame,
	slotOf,
	useAction,
	useHost,
	useLinks,
	useMessages,
	useNarrowViewport,
	usePublicHref,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { copyMentionParts, dragMentions } from "@earendil-works/pi-roam/v1/web/mentions";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Action } from "./action.tsx";
import { AskAgent } from "./ask-agent.tsx";
import type { Scene } from "./board-view.tsx";
import styles from "./board.module.css";
import { BoardView } from "./contract.ts";
import { compactFocus, duration, instant, period, sceneTarget } from "./inspection.ts";
import { evidenceMention } from "./mention.ts";
import { type Anchor, type Author, type Capture, Key, type Panel, type Selection, type Thread } from "./model.ts";
import { strataPlugin } from "./plugin.ts";
import { boardRoute, type CaptureSpot } from "./route.ts";
import { viewMessages } from "./view-messages.ts";

export function EvidenceLink({
	board,
	spot,
}: {
	board: Pick<Scene, "workspace" | "thing" | "meta">;
	spot: CaptureSpot;
}) {
	const { t } = useMessages(viewMessages);
	const links = useLinks();
	const publicHref = usePublicHref();
	if (!publicHref || !board.meta) return null;
	const { workspace, thing } = board;
	const { capture, anchor, thread, comment } = spot;
	const href = publicHref(
		links.href(
			{ kind: "thing", workspace, thing },
			{ kind: "view", view: BoardView, piece: boardRoute.format(spot) },
		),
	);
	const mention = anchor && evidenceMention({ workspace, board: thing, capture, anchor, thread, comment });
	const label = t(comment ? "copyReply" : thread ? "copyThread" : anchor ? "copyAnchor" : "copyCapture");
	const expiry = board.meta.expiresAt === null ? t("pinned") : t("expires", `${instant(board.meta.expiresAt)} UTC`);
	return (
		<CopyButton
			icon={<LinkIcon />}
			data-strata-link={href}
			draggable={!!mention}
			title={`${label}. ${expiry}${mention ? `. ${t("drag")}` : ""}`}
			aria-description={expiry}
			aria-label={label}
			copiedLabel={t("copied")}
			errorLabel={t("copyError")}
			value={href}
			onDragStart={(event) => {
				if (mention) dragMentions(event.dataTransfer, { from: workspace, mentions: [mention] }, href);
			}}
			onCopy={(event) => {
				if (!mention) return;
				copyMentionParts(event.clipboardData, [mention]);
				event.clipboardData.setData("text/plain", href);
				event.preventDefault();
			}}
		/>
	);
}

function Byline({ author, at }: { author: Author; at: number }) {
	const { t } = useMessages(viewMessages);
	return (
		<div className={styles.meta}>
			<span>
				{author.kind === "person"
					? author.name
					: author.kind === "agent"
						? t("agent", author.session)
						: t("example")}
			</span>
			<time dateTime={new Date(at).toISOString()}>{instant(at)} UTC</time>
		</div>
	);
}

function summary({ frames }: Capture, selection: Selection) {
	const { series, span, rows, interval } = selection;
	const trace = frames.spans.find((item) => item.id === span);
	return [
		series && (frames.blocks ?? frames.series).find((item) => item.id === series)?.label,
		interval && period(interval),
		trace && `${trace.name} · ${duration(trace.durationMs)}`,
		rows?.join(", "),
	]
		.filter(Boolean)
		.join(" · ");
}

export function Markers({
	scene,
	panel,
	match,
}: {
	scene: Scene;
	panel: Panel;
	match?: (selection: Selection) => boolean;
}) {
	const { t } = useMessages(viewMessages);
	const marks = scene.review.anchors.flatMap((anchor, i) => {
		if (match && !match(anchor.focus.selection)) return [];
		return panel.id === sceneTarget(scene.capture.definition, anchor.focus) ? [{ anchor, n: i + 1 }] : [];
	});
	if (!marks.length) return null;
	return (
		<div className={styles.markers}>
			{marks.map(({ anchor, n }) => (
				<Button
					key={anchor.id}
					data-strata-marker={anchor.id}
					hierarchy="secondary"
					title={anchor.note ?? summary(scene.capture, anchor.focus.selection)}
					aria-label={t("marker", n)}
					aria-expanded={scene.active?.id === anchor.id}
					onClick={() => scene.open(anchor.id)}
				>
					#{n}
				</Button>
			))}
		</div>
	);
}

function SelectionDetails({ scene }: { scene: Scene }) {
	const { t } = useMessages(viewMessages);
	const { capture, focus, update } = scene;
	const { selection } = focus;
	const { frames } = capture;
	const span = frames.spans.find((item) => item.id === selection.span);
	const rows = new Set(selection.rows);
	const selected = summary(capture, selection);
	return (
		<div className={styles.stack}>
			<div className={styles.between}>
				<h3 className={styles.heading}>{t("selection")}</h3>
				{selected && (
					<Action label={t("clear")} onClick={() => update({ ...focus, selection: {} })}>
						<CloseIcon />
					</Action>
				)}
			</div>
			<p className={selected ? styles.selection : styles.secondary} role="status">
				{selected || t("select")}
			</p>
			{span && (
				<div className={styles.detail}>
					<span>
						{t("trace", span.traceId)} · {span.id}
					</span>
					<span>
						{instant(span.start)} UTC · {span.durationMs} ms
					</span>
				</div>
			)}
			{frames.logs
				.filter((row) => rows.has(row.id))
				.map((row) => (
					<div key={row.id} className={styles.detail}>
						<span>
							{instant(row.at)} UTC · {row.id}
						</span>
						{row.traceId && <span>{t("trace", row.traceId)}</span>}
						<span>{row.message}</span>
					</div>
				))}
		</div>
	);
}

const notes = plugin(strataPlugin.name).pageSlot<string>("notes", {
	initial: "",
	stored: { schema: str({ max: 2000 }), version: 1, evict: "last" },
});

export function Tray({ scene }: { scene: Scene }) {
	const { t } = useMessages(viewMessages);
	const { capture, review, held, active } = scene;
	const focus = compactFocus(scene.focus, capture.frames.spans);
	const [expanded, setExpanded] = useState(false);
	const phone = useNarrowViewport();
	const sheet = useSheet();
	const discuss = held.can.discuss;
	const mark = useAction(discuss);
	const noteSlot = slotOf(useHost(), notes, `${scene.thing}/${capture.id}`);
	const note = useSyncExternalStore(noteSlot.subscribe, noteSlot.read);
	const [stored, setStored] = useState(true);
	const request = useRef<{ key: string; id: string }>(undefined);
	const [saved, setSaved] = useState<string>();
	const title = t("evidence", review.anchors.length);
	const selected = summary(capture, focus.selection);
	const oversized = (focus.expanded?.length ?? 0) > 100 || (focus.selection.rows?.length ?? 0) > 100;
	useEffect(() => {
		if (!phone && sheet.isOpen("evidence")) sheet.close();
	}, [phone, sheet]);
	const open = (id: string) => {
		scene.open(id);
		if (sheet.isOpen("evidence")) sheet.close();
		setExpanded(false);
	};
	// A receipt and a refreshed discussion may arrive in either order. Never navigate to a missing anchor.
	const opened = useRef<string>(undefined);
	const received = review.anchors.find((item) => item.id === saved);
	useEffect(() => {
		if (received && opened.current !== received.id) {
			opened.current = received.id;
			scene.open(received.id);
		}
	}, [received, scene]);
	const save = async (includeNote: boolean) => {
		if (!discuss || !selected || oversized || (includeNote && !note.trim())) return;
		const evidence = { capture: capture.id, mark: includeNote ? { focus, note: note.trim() } : { focus } };
		const key = JSON.stringify(evidence);
		if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
		const attempt = request.current.id;
		const result = await mark.run((ctx) => discuss.mark({ ...evidence, request: attempt }, ctx));
		if (result.kind === "done") {
			if (includeNote && noteSlot.read() === note) noteSlot.remove();
			if (sheet.isOpen("evidence")) sheet.close();
			setExpanded(false);
			request.current = undefined;
			setSaved(result.value.id);
		}
	};
	const body = (
		<div className={styles.trayContent} data-selectable="">
			<SelectionDetails scene={scene} />
			<p className={styles.secondary}>{t("shared")}</p>
			{discuss && selected && (
				<div className={styles.editor}>
					<label>
						{t("note")}
						<TextArea
							rows={2}
							maxLength={2000}
							data-strata-note=""
							value={note}
							onChange={(event) => setStored(noteSlot.set(event.target.value))}
						/>
					</label>
					{!stored && <ErrorLine text={t("notSaved")} />}
					{note.trim() && (
						<Button
							hierarchy="secondary"
							data-strata-save-note=""
							disabled={oversized}
							pending={mark.pending || (!!saved && !received)}
							onClick={() => save(true)}
						>
							{t("saveNote")}
						</Button>
					)}
					{phone && <ErrorLine text={mark.error} />}
				</div>
			)}
			{!review.anchors.length && <p className={styles.secondary}>{t("noEvidence")}</p>}
			{review.anchors.map((anchor, i) => {
				const threads = review.threads.filter((thread) => thread.anchor === anchor.id);
				return (
					<div className={styles.entry} key={anchor.id} data-active={active === anchor || undefined}>
						<div className={styles.between}>
							<Button
								data-strata-anchor={anchor.id}
								hierarchy="tertiary"
								aria-expanded={anchor.id === active?.id}
								onClick={() => open(anchor.id)}
							>
								{t("markTitle", i + 1)}
								{threads.length > 0 &&
									` · ${threads.every((thread) => thread.resolved) ? t("resolved") : t("threads", threads.length)}`}
							</Button>
							<EvidenceLink board={scene} spot={{ kind: "capture", capture: capture.id, anchor: anchor.id }} />
						</div>
						{anchor.note && <p className={styles.words}>{anchor.note}</p>}
						<p className={styles.secondary}>{summary(capture, anchor.focus.selection)}</p>
						<Byline author={anchor.author} at={anchor.at} />
					</div>
				);
			})}
		</div>
	);
	return (
		<>
			<div className={styles.trayHead}>
				<h3 className={styles.heading}>{title}</h3>
				<Button
					hierarchy="tertiary"
					data-strata-tray-toggle=""
					aria-expanded={phone ? sheet.isOpen("evidence") : expanded}
					onClick={() => (phone ? sheet.open("evidence") : setExpanded(!expanded))}
				>
					{title}
				</Button>
				{discuss && (
					<Button
						data-strata-mark=""
						hierarchy="secondary"
						disabled={!selected || oversized}
						pending={mark.pending || (!!saved && !received)}
						onClick={() => save(false)}
					>
						{t("save")}
					</Button>
				)}
				{oversized && <span className={styles.warning}>{t("limit")}</span>}
				<ErrorLine text={mark.error} />
			</div>
			{phone ? (
				sheet.isOpen("evidence") && (
					<SheetFrame title={title} onClose={sheet.close}>
						{body}
					</SheetFrame>
				)
			) : (
				<div className={styles.trayList} data-expanded={expanded || undefined}>
					{body}
				</div>
			)}
		</>
	);
}

export function ReviewPanel({
	scene,
	active,
	thread,
	comment,
}: {
	scene: Scene;
	active: Anchor;
	thread?: string;
	comment?: string;
}) {
	const { t } = useMessages(viewMessages);
	const panel = useRef<HTMLElement>(null);
	const threads = scene.review.threads.filter((item) => item.anchor === active.id);
	const number = scene.review.anchors.findIndex((item) => item.id === active.id) + 1;
	const title = t("markTitle", number);
	useEffect(() => {
		const element = panel.current;
		if (!element) return;
		const target = element.querySelector<HTMLElement>("[data-strata-target]") ?? element;
		target.focus({ preventScroll: true });
		target.scrollIntoView({ block: "nearest" });
	}, [active.id, thread, comment]);
	if (!scene.meta) return null;
	return (
		<section tabIndex={-1} ref={panel} data-strata-review={active.id} className={styles.review} aria-label={title}>
			<div className={styles.between}>
				<h4 className={styles.heading}>{title}</h4>
				<div className={styles.line}>
					<Button hierarchy="tertiary" onClick={() => scene.open(active.id)}>
						{t("restore")}
					</Button>
					<EvidenceLink board={scene} spot={{ kind: "capture", capture: scene.capture.id, anchor: active.id }} />
					<Action label={t("close")} onClick={scene.close}>
						<CloseIcon />
					</Action>
				</div>
			</div>
			<p className={styles.selection}>{summary(scene.capture, active.focus.selection)}</p>
			<Byline author={active.author} at={active.at} />
			<span className={styles.meta}>
				{scene.meta.expiresAt === null ? t("pinned") : t("expires", `${instant(scene.meta.expiresAt)} UTC`)}
			</span>
			{active.note && <p className={styles.words}>{active.note}</p>}
			{threads.map((item) => (
				<Discussion
					key={item.id}
					scene={scene}
					anchor={active}
					item={item}
					target={item.id === thread}
					reply={item.id === thread ? comment : undefined}
				/>
			))}
			{scene.held.can.discuss && <Editor scene={scene} anchor={active} />}
		</section>
	);
}

function Discussion({
	scene,
	anchor,
	item,
	target,
	reply,
}: {
	scene: Scene;
	anchor: Anchor;
	item: Thread;
	target: boolean;
	reply?: string;
}) {
	const { t } = useMessages(viewMessages);
	const { capture, review, held } = scene;
	const discuss = held.can.discuss;
	const resolve = useAction(discuss);
	const original = slotOf(useHost(), drafts, `${scene.thing}/${capture.id}/${anchor.id}/`);
	return (
		<article
			className={styles.entry}
			tabIndex={-1}
			data-strata-thread={item.id}
			data-strata-target={(target && !reply) || undefined}
		>
			<div className={styles.line}>
				{item.resolved && <strong>{t("resolved")}</strong>}
				{discuss && !item.resolved && (
					<AskAgent scene={scene} anchor={anchor} thread={item} currentDraft={() => draftRef(original)} />
				)}
				{discuss && (
					<Button
						hierarchy="tertiary"
						data-strata-resolve={item.id}
						pending={resolve.pending}
						onClick={() =>
							resolve.run((ctx) =>
								discuss.resolve({ capture: capture.id, thread: item.id, resolved: !item.resolved }, ctx),
							)
						}
					>
						{t(item.resolved ? "reopen" : "resolve")}
					</Button>
				)}
				<EvidenceLink
					board={scene}
					spot={{ kind: "capture", capture: capture.id, anchor: anchor.id, thread: item.id }}
				/>
				<ErrorLine text={resolve.error} />
			</div>
			{item.comments.map((comment) => (
				<div
					key={comment.id}
					className={styles.stack}
					data-strata-comment-id={comment.id}
					tabIndex={-1}
					data-strata-target={comment.id === reply || undefined}
				>
					<div className={styles.between}>
						<Byline author={comment.author} at={comment.at} />
						<EvidenceLink
							board={scene}
							spot={{
								kind: "capture",
								capture: capture.id,
								anchor: anchor.id,
								thread: item.id,
								comment: comment.id,
							}}
						/>
					</div>
					<p className={styles.words}>{comment.text}</p>
					{comment.citations.length > 0 && (
						<div className={styles.line}>
							{comment.citations.map((citation) => (
								<Button key={citation} hierarchy="secondary" onClick={() => scene.open(citation)}>
									{t("markTitle", review.anchors.findIndex((mark) => mark.id === citation) + 1)}
								</Button>
							))}
						</div>
					)}
				</div>
			))}
			{discuss && !item.resolved && <Editor scene={scene} anchor={anchor} thread={item.id} />}
		</article>
	);
}

const Draft = obj({ text: str({ max: 2000 }), citations: arr(Key, { max: 12 }), request: str({ max: 96 }) });
const drafts = plugin(strataPlugin.name).pageSlot<Static<typeof Draft>>("drafts", {
	initial: { text: "", citations: [], request: "" },
	stored: { schema: Draft, version: 1, evict: "last" },
});

function draftRef(slot: { read: () => { request: string }; remove: () => void }, request = slot.read().request) {
	return {
		request,
		clear: () => {
			if (slot.read().request === request) slot.remove();
		},
	};
}

function Editor({ scene, anchor, thread }: { scene: Scene; anchor: Anchor; thread?: string }) {
	const { t } = useMessages(viewMessages);
	const capture = scene.capture.id;
	const slot = slotOf(useHost(), drafts, `${scene.thing}/${capture}/${anchor.id}/${thread ?? ""}`);
	const draft = useSyncExternalStore(slot.subscribe, slot.read);
	const [saved, setSaved] = useState(true);
	const discuss = scene.held.can.discuss;
	const post = useAction(discuss);
	const change = (text: string, citations: string[]) =>
		setSaved(slot.set({ text, citations, request: crypto.randomUUID() }));
	const submit = async () => {
		if (!discuss || !draft.text.trim()) return;
		const { text, citations, request } = draft;
		const result = await post.run((ctx) =>
			thread
				? discuss.reply({ capture, thread, text, citations, request }, ctx)
				: discuss.comment({ capture, anchor: anchor.id, text, request }, ctx),
		);
		if (result.kind === "done" && slot.read().request === request) slot.remove();
	};
	const label = t(thread ? "reply" : "newThread");
	return (
		<div className={styles.editor}>
			<label>
				{label}
				<TextArea
					rows={2}
					maxLength={2000}
					data-strata-comment={!thread ? "" : undefined}
					data-strata-reply={thread}
					value={draft.text}
					onChange={(event) => change(event.target.value, draft.citations)}
				/>
			</label>
			{thread && (
				<details>
					<summary>
						{t("cite")} ({draft.citations.length})
					</summary>
					<div className={styles.line}>
						{scene.review.anchors.map((item, i) => {
							const cited = draft.citations.includes(item.id);
							return (
								<label className={styles.line} key={item.id}>
									<Checkbox.Root
										checked={cited}
										disabled={!cited && draft.citations.length >= 12}
										onCheckedChange={(on) =>
											change(
												draft.text,
												on ? [...draft.citations, item.id] : draft.citations.filter((id) => id !== item.id),
											)
										}
									>
										<Checkbox.Indicator />
									</Checkbox.Root>
									{t("markTitle", i + 1)}
								</label>
							);
						})}
					</div>
				</details>
			)}
			<p className={styles.secondary}>{t("private")}</p>
			{!saved && <ErrorLine text={t("notSaved")} />}
			<div className={styles.line}>
				<Button
					hierarchy="secondary"
					data-strata-post={!thread ? "" : undefined}
					data-strata-send={thread}
					disabled={!draft.text.trim()}
					pending={post.pending}
					onClick={submit}
				>
					{t(thread ? "reply" : "comment")}
				</Button>
				{!thread && (
					<AskAgent scene={scene} anchor={anchor} draft={{ text: draft.text, ...draftRef(slot, draft.request) }} />
				)}
				<ErrorLine text={post.error} />
			</div>
		</div>
	);
}
