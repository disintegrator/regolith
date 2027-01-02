// Entirely private: this control has no route, publication, live feed or agent methods.
import { Button, Stack } from "@earendil-works/elanor-react";
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	CloseIcon,
	type Owned,
	PageConnection,
	SheetFrame,
	useAction,
	useMessages,
	useRegistry,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Action } from "./action.tsx";
import type { Props } from "./board-view.tsx";
import type { PilotPlan } from "./contract.ts";
import type { Series } from "./model.ts";
import { onceMessages } from "./once-messages.ts";
import styles from "./once.module.css";
import { pilotMessages } from "./pilot-messages.ts";
import { completeCounts, Consent, Counts, Scope, Time, usePreviewBoard } from "./preview-details.tsx";
import { endpoint, limits } from "./source/limits.ts";

type Board = Pick<Props, "workspace" | "thing">;
export type PilotCalls = Pick<
	NonNullable<Props["held"]["can"]["previewOnce"]>,
	"pilotAvailable" | "preparePilot" | "pilotCurrent" | "approvePilot" | "revokePilot"
>;
type Details =
	| { kind: "request"; plan: PilotPlan }
	| { kind: "result"; plan: PilotPlan; series: Series; captured: number };
type Notice = "cancelled" | "expired" | "unavailable" | "lost" | "failed";
type Step = Details | { kind: "pending"; text: "preparing" | "reading" } | { kind: "ended"; text: Notice };
type Attempt = { phase: AbortController; approved: boolean; id?: string; expiry?: number; check?: number };

// Only show a canonical HTTPS origin (no user info, query or fragment) and the one operation described below.
function matches(plan: PilotPlan, board: Board, base: number) {
	return (
		plan.base === base &&
		plan.board === board.thing &&
		plan.origin.startsWith("https://") &&
		URL.parse(plan.origin)?.origin === plan.origin &&
		plan.source === "https.v1" &&
		plan.operation === limits.operation &&
		plan.bytes === limits.bytes &&
		plan.timeoutMs === limits.timeoutMs &&
		plan.service === "sample" &&
		plan.region === "all" &&
		plan.stepMs === limits.stepMs &&
		plan.buckets === limits.buckets &&
		plan.window.from % plan.stepMs === 0 &&
		plan.window.to - plan.window.from === plan.buckets * plan.stepMs
	);
}

export function PrivatePilot({
	board,
	access,
	base,
	hold,
}: {
	board: Board;
	access: Owned & PilotCalls;
	base: number;
	hold?: () => void;
}) {
	const { t } = useMessages(pilotMessages);
	const common = useMessages(onceMessages);
	const sheet = useSheet();
	const connection = useRegistry(PageConnection);
	const online = connection === undefined || connection === "connected";
	const active = useRef<Attempt>(undefined);
	const body = useRef<HTMLDivElement>(null);
	const [available, setAvailable] = useState(false);
	const [step, setStep] = useState<Step>();
	const { overlap: call } = useAction(access);
	const { pilotAvailable, revokePilot } = access;
	// This asks only about the local grant. Hidden by default, including while loading or on failure.
	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		queueMicrotask(async () => {
			if (signal.aborted) return;
			if (!online) return setAvailable(false);
			const answer = await call((ctx) => pilotAvailable({}, withAbortSignal(signal, ctx)));
			if (!signal.aborted) setAvailable(answer.kind === "done" && answer.value);
		});
		return () => controller.abort();
	}, [online, call, pilotAvailable]);
	const finish = useCallback(
		(text?: Notice) => {
			const attempt = active.current;
			active.current = undefined;
			if (attempt) {
				clearTimeout(attempt.expiry);
				clearTimeout(attempt.check);
				attempt.phase.abort();
				const id = attempt.id;
				if (id && online) void call((ctx) => revokePilot({ id }, ctx));
				// Approval spends the grant even if delivery was uncertain. Denial alone permits a fresh review.
				if (attempt.approved || text) setAvailable(false);
			}
			if (text) body.current?.focus();
			setStep(text ? { kind: "ended", text } : undefined);
		},
		[call, revokePilot, online],
	);
	useLayoutEffect(() => {
		if (!online && active.current) finish("lost");
	}, [online, finish]);

	// Verify locally before rendering either stage and while it remains open. Never poll the source.
	// Stopping the phase on approval prevents a late status from crossing the transition to a spent grant.
	const show = (attempt: Attempt, details: Details) => {
		const { signal } = attempt.phase;
		const { id, expiresAt } = details.plan;
		const check = async () => {
			if (signal.aborted) return;
			const status = await call((ctx) => access.pilotCurrent({ id }, withAbortSignal(signal, ctx)));
			if (signal.aborted) return;
			if (Date.now() >= expiresAt) return finish("expired");
			if (status.kind === "failed" || !status.value) return finish("lost");
			setStep(details);
			attempt.check = window.setTimeout(check, 1000);
		};
		void check();
	};
	const start = async () => {
		if (!available || !online || active.current || sheet.isOpen("pilot")) return;
		hold?.();
		const attempt: Attempt = { phase: new AbortController(), approved: false };
		active.current = attempt;
		setStep({ kind: "pending", text: "preparing" });
		sheet.open("pilot", { ended: () => finish() });
		// No external read on preparation. Release even a late receipt without reviving its sheet.
		const reply = await call((ctx) => access.preparePilot({ base }, ctx));
		if (attempt.phase.signal.aborted) {
			if (reply.kind === "done") void call((ctx) => revokePilot({ id: reply.value.id }, ctx));
			return;
		}
		if (reply.kind === "failed") return finish("unavailable");
		const plan = reply.value;
		attempt.id = plan.id;
		if (!matches(plan, board, base)) return finish("unavailable");
		if (Date.now() >= plan.expiresAt) return finish("expired");
		attempt.expiry = window.setTimeout(() => finish("expired"), plan.expiresAt - Date.now());
		show(attempt, { kind: "request", plan });
	};
	const approve = async (plan: PilotPlan) => {
		const attempt = active.current;
		if (!online || !attempt || attempt.approved || attempt.id !== plan.id) return;
		if (Date.now() >= plan.expiresAt) return finish("expired");
		attempt.approved = true;
		clearTimeout(attempt.check);
		attempt.phase.abort();
		attempt.phase = new AbortController();
		const { signal } = attempt.phase;
		// Move focus off Approve before the button leaves. The next Tab goes to Cancel while reading.
		body.current?.focus();
		setStep({ kind: "pending", text: "reading" });
		const reply = await call((ctx) => access.approvePilot({ plan }, withAbortSignal(signal, ctx)));
		if (signal.aborted) return;
		if (Date.now() >= plan.expiresAt) return finish("expired");
		if (reply.kind === "failed") return finish("failed");
		const { snapshot } = reply.value;
		const series = completeCounts(plan, snapshot);
		if (!series || snapshot.revision !== plan.base || snapshot.frames.version !== "counts.v1")
			return finish("failed");
		show(attempt, { kind: "result", plan, series, captured: snapshot.createdAt });
	};
	return (
		<>
			{available && online && (
				<Button hierarchy="secondary" aria-haspopup="dialog" onClick={start}>
					{t("open")}
				</Button>
			)}
			{sheet.isOpen("pilot") && step && (
				<SheetFrame title={t("open")} onClose={sheet.close}>
					<Stack ref={body} tabIndex={-1} className={styles.sheet} gap="medium">
						{step.kind === "pending" || step.kind === "ended" ? (
							<>
								<p role="status">{t(step.text)}</p>
								{step.text === "reading" && (
									<Button onClick={() => finish("cancelled")}>{common.t("cancel")}</Button>
								)}
								{step.kind === "ended" && (
									<Action label={t("close")} onClick={sheet.close}>
										<CloseIcon />
									</Action>
								)}
							</>
						) : (
							<Review key={step.kind} {...{ board, step, approve, finish }} close={sheet.close} />
						)}
					</Stack>
				</SheetFrame>
			)}
		</>
	);
}

function Review({
	board,
	step,
	approve,
	finish,
	close,
}: {
	board: Board;
	step: Details;
	approve: (plan: PilotPlan) => void;
	finish: (text: Notice) => void;
	close: () => void;
}) {
	const { t } = useMessages(pilotMessages);
	const common = useMessages(onceMessages);
	const { plan, kind } = step;
	const location = usePreviewBoard(board, plan);
	const title = useRef<HTMLHeadingElement>(null);
	useLayoutEffect(() => {
		if (location.kind === "failed") finish("lost");
		else title.current?.focus();
	}, [location.kind, finish]);
	if (location.kind !== "ready") return <p role="status">{common.t("locating")}</p>;
	return (
		<>
			<h3 ref={title} tabIndex={-1} className={styles.title}>
				{t(kind)}
			</h3>
			{kind === "request" && <p>{t("intro")}</p>}
			<dl className={styles.facts}>
				<dt>{t("origin")}</dt>
				<dd>
					<bdi dir="ltr">{plan.origin}</bdi>
				</dd>
				<dt>{t("source")}</dt>
				<dd>
					{plan.source} · {t("revision", plan.revision)}
				</dd>
				{kind === "request" && (
					<>
						<dt>{common.t("board")}</dt>
						<dd>
							<bdi>{location.name}</bdi> · {common.t("revision", plan.base)}
						</dd>
						<dt>{common.t("operation")}</dt>
						<dd>
							{plan.operation} · {endpoint.method} {endpoint.path}
							<br />
							{common.t("count", plan.buckets, plan.stepMs / 1000)}
						</dd>
					</>
				)}
				<Scope plan={plan} />
				{kind === "request" ? (
					<>
						<dt>{common.t("cost")}</dt>
						<dd>
							{t("attempt")}
							<br />
							{t("limits", plan.timeoutMs / 1000, plan.bytes)}
							<br />
							<strong>{t("cost")}</strong>
						</dd>
					</>
				) : (
					<>
						<dt>{common.t("captured")}</dt>
						<dd>
							<Time at={step.captured} />
						</dd>
					</>
				)}
				<dt>{t("recipient")}</dt>
				<dd>{t("privacy")}</dd>
				<dt>{common.t("expires")}</dt>
				<dd>
					<Time at={plan.expiresAt} />
				</dd>
			</dl>
			{kind === "request" ? (
				<Consent
					key={location.name}
					label={t("confirm")}
					description={t("help")}
					cancel={common.t("deny")}
					action={t("approve")}
					back={close}
					proceed={() => approve(plan)}
				/>
			) : (
				<>
					<Counts series={step.series} label={t("events")} />
					<div className={styles.actions}>
						<Button onClick={close}>{t("discard")}</Button>
					</div>
				</>
			)}
		</>
	);
}
