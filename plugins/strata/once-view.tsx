// A private preview lives for one open sheet. No route, live feed, saved draft or worker can replay either decision.
import { Button, Stack } from "@earendil-works/elanor-react";
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	CheckRow,
	ErrorLine,
	locatedThing,
	PageConnection,
	RowList,
	RowNote,
	SheetFrame,
	useAction,
	useLocate,
	useMessages,
	useNames,
	useRegistry,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Props } from "./board-view.tsx";
import type { OncePlan } from "./contract.ts";
import { instant } from "./inspection.ts";
import type { Capture } from "./model.ts";
import { onceMessages } from "./once-messages.ts";
import styles from "./once.module.css";

type Permission = NonNullable<Props["held"]["can"]["previewOnce"]>;
type Review =
	| { kind: "request"; plan: OncePlan }
	| { kind: "private" | "share"; plan: OncePlan; snapshot: Capture; confirmation: string };
type Notice = "expired" | "cancelled" | "failed" | "uncertain" | "offline" | "incomplete";
type Step =
	| Review
	| { kind: "pending"; text: "preparing" | "reading" | "saving" }
	| { kind: "ended"; text: Notice; error?: string };
type Attempt = { controller: AbortController; busy: boolean; id?: string; timer?: number; saving?: boolean };

export function PreviewOnce({ board, hold }: { board: Props; hold?: () => void }) {
	const access = board.held.can.edit && board.held.can.previewOnce;
	const base = board.held.data.manifest.revision;
	// A revoked grant, another board or a new revision takes the sheet and its pending calls with it.
	return access && <Launcher key={`${board.workspace}:${board.thing}:${base}`} {...{ board, access, base, hold }} />;
}

function Launcher({
	board,
	access,
	base,
	hold,
}: {
	board: Props;
	access: Permission;
	base: number;
	hold?: () => void;
}) {
	const { t } = useMessages(onceMessages);
	const sheet = useSheet();
	const connection = useRegistry(PageConnection);
	const online = connection === undefined || connection === "connected";
	const active = useRef<Attempt>(undefined);
	const [step, setStep] = useState<Step>();
	// A new sheet never waits on an earlier cancelled call. Only one action at a time within a sheet.
	const { overlap: call } = useAction(access);
	const { overlap: revoke } = useAction(access);
	const finish = useCallback(
		(text?: Notice, error?: string) => {
			const attempt = active.current;
			active.current = undefined;
			if (attempt) {
				clearTimeout(attempt.timer);
				attempt.controller.abort();
				const id = attempt.id;
				if (id && online) void revoke((ctx) => access.revokeOnce({ id }, ctx));
			}
			setStep(text ? { kind: "ended", text, error } : undefined);
		},
		[access, revoke, online],
	);
	useLayoutEffect(() => {
		if (!online && active.current) finish(active.current.saving ? "uncertain" : "offline");
	}, [online, finish]);
	const start = async () => {
		if (!online || active.current || sheet.isOpen("once")) return;
		hold?.();
		const attempt: Attempt = { controller: new AbortController(), busy: true };
		const { signal } = attempt.controller;
		active.current = attempt;
		setStep({ kind: "pending", text: "preparing" });
		// ended runs for Escape, Back and unmount as well as the explicit Deny and Discard buttons.
		sheet.open("once", { ended: () => finish() });
		// Preparing never dispatches. Let its receipt arrive even after dismissal so a late reservation
		// can be released by ID without reviving the sheet. Approval and sharing are always abortable.
		const reply = await call((ctx) => access.prepareOnce({ base }, ctx));
		if (signal.aborted) {
			if (reply.kind === "done") void revoke((ctx) => access.revokeOnce({ id: reply.value.id }, ctx));
			return;
		}
		if (reply.kind === "failed") return finish("failed", reply.error);
		const plan = reply.value;
		attempt.id = plan.id;
		if (Date.now() >= plan.expiresAt) return finish("expired");
		attempt.timer = window.setTimeout(
			() => finish(attempt.saving ? "uncertain" : "expired"),
			Math.max(0, plan.expiresAt - Date.now()),
		);
		attempt.busy = false;
		setStep({ kind: "request", plan });
	};
	const submit = async (review: Review) => {
		const attempt = active.current;
		const { plan } = review;
		if (!online || !attempt || attempt.busy || attempt.id !== plan.id || review.kind === "private") return;
		if (Date.now() >= plan.expiresAt) return finish("expired");
		const { signal } = attempt.controller;
		attempt.busy = true;
		if (review.kind === "request") {
			setStep({ kind: "pending", text: "reading" });
			const result = await call((ctx) => access.approveOnce({ plan }, withAbortSignal(signal, ctx)));
			if (signal.aborted) return;
			if (result.kind === "failed") return finish("failed", result.error);
			if (Date.now() >= plan.expiresAt) return finish("expired");
			// The table reviews one complete minute series. Never offer to save an empty or partial result.
			const { frames } = result.value.snapshot;
			if (
				frames.truncated ||
				frames.series.length !== 1 ||
				frames.series[0]!.samples.length !== plan.buckets ||
				frames.series[0]!.samples.some(
					({ at, value }, i) => at !== plan.window.from + i * plan.stepMs || value === null,
				)
			)
				return finish("incomplete");
			attempt.busy = false;
			setStep({ kind: "private", plan, ...result.value });
			return;
		}
		attempt.saving = true;
		setStep({ kind: "pending", text: "saving" });
		const receipt = await call((ctx) =>
			access.shareOnce({ id: plan.id, confirmation: review.confirmation }, withAbortSignal(signal, ctx)),
		);
		if (signal.aborted) return;
		if (receipt.kind === "failed") return finish("uncertain", receipt.error);
		attempt.id = undefined;
		board.route.go({ kind: "capture", capture: receipt.value.id });
		sheet.close();
	};
	return (
		<>
			<Button hierarchy="secondary" aria-haspopup="dialog" disabled={!online} onClick={start}>
				{t("open")}
			</Button>
			{sheet.isOpen("once") && (
				<SheetFrame title={t("open")} onClose={sheet.close}>
					<Stack className={styles.sheet} gap="medium">
						{step?.kind === "pending" ? (
							<>
								<p role="status">{t(step.text)}</p>
								{step.text === "reading" && <Button onClick={() => finish("cancelled")}>{t("cancel")}</Button>}
							</>
						) : step?.kind === "ended" ? (
							<>
								<p role="status">{t(step.text)}</p>
								<ErrorLine text={step.error} />
								<Button onClick={sheet.close}>{t("close")}</Button>
							</>
						) : (
							step && (
								<Details
									key={step.kind}
									board={board}
									review={step}
									close={sheet.close}
									change={setStep}
									submit={submit}
								/>
							)
						)}
					</Stack>
				</SheetFrame>
			)}
		</>
	);
}

function Time({ at }: { at: number }) {
	return <time dateTime={new Date(at).toISOString()}>{instant(at)} UTC</time>;
}

type DetailsProps = {
	board: Props;
	review: Review;
	close: () => void;
	change: (next: Review) => void;
	submit: (review: Review) => void;
};

function Details({ board, review, close, change, submit }: DetailsProps) {
	const { t } = useMessages(onceMessages);
	const { workspace, thing } = board;
	const { plan, kind } = review;
	const names = useNames();
	const location = useLocate({ kind: "thing", workspace, thing });
	const row = locatedThing(location);
	const title = useRef<HTMLHeadingElement>(null);
	useLayoutEffect(() => {
		title.current?.focus();
	}, [location.kind]);
	if (location.kind === "loading") return <p role="status">{t("locating")}</p>;
	if (location.kind === "failed") return <ErrorLine text={location.error} />;
	// An inherited board is published at its own home, not in the place it was opened through.
	const path = location.kind === "ready" ? location.path : [];
	const home = path.findIndex((p) => p.workspace === plan.home);
	if (!row?.letIn || !row.available || row.thing !== plan.board || (row.from ?? workspace) !== plan.home || home < 0)
		return <ErrorLine text={t("unavailable")} />;
	const destination = [
		...path.slice(0, home + 1).map((p) => names.place(p.kind, p.name)),
		names.thing(row.kind, row.name),
	].join(" › ");
	return (
		<>
			<h3 ref={title} tabIndex={-1} className={styles.title}>
				{t(kind)}
			</h3>
			{kind === "request" && <p>{t("privacy")}</p>}
			{kind === "share" && <p>{t("audience")}</p>}
			<dl className={styles.facts}>
				<dt>{t(kind === "share" ? "destination" : "board")}</dt>
				<dd>
					<bdi>{destination}</bdi> · {t("revision", plan.base)}
				</dd>
				{kind === "request" && (
					<>
						<dt>{t("source")}</dt>
						<dd>{plan.source}</dd>
						<dt>{t("operation")}</dt>
						<dd>
							{plan.operation} · {t("count", plan.buckets, plan.stepMs / 1000)}
						</dd>
					</>
				)}
				<dt>{t("scope")}</dt>
				<dd>
					{t("filters", plan.service, plan.region)}
					<br />
					{t("fixed")}
				</dd>
				<dt>{t("start")}</dt>
				<dd>
					<Time at={plan.window.from} />
				</dd>
				<dt>{t("end")}</dt>
				<dd>
					<Time at={plan.window.to} />
				</dd>
				{kind === "request" ? (
					<>
						<dt>{t("cost")}</dt>
						<dd>
							{t("attempt")}
							<br />
							{t("limits", plan.timeoutMs / 1000, plan.bytes)}
						</dd>
					</>
				) : (
					<>
						<dt>{t("captured")}</dt>
						<dd>
							<Time at={review.snapshot.createdAt} />
						</dd>
						<dt>{t("contents")}</dt>
						<dd>
							{review.snapshot.definition.panels[0]!.title} · {review.snapshot.frames.version}
						</dd>
					</>
				)}
				<dt>{t("expires")}</dt>
				<dd>
					<Time at={plan.expiresAt} />
				</dd>
			</dl>
			{kind !== "request" && (
				<>
					<RowNote>{t("onlyCounts")}</RowNote>
					<Counts capture={review.snapshot} />
				</>
			)}
			{kind === "share" && <RowNote>{t("retention")}</RowNote>}
			{kind === "private" ? (
				<div className={styles.actions}>
					<Button hierarchy="tertiary" onClick={close}>
						{t("discard")}
					</Button>
					<Button onClick={() => change({ ...review, kind: "share" })}>{t("review")}</Button>
				</div>
			) : (
				<Confirm
					key={destination}
					sharing={kind === "share"}
					proceed={() => submit(review)}
					back={kind === "request" ? close : () => change({ ...review, kind: "private" })}
				/>
			)}
		</>
	);
}

/** The same complete table for inspection and consent. No selection, pagination or hidden records. */
function Counts({ capture }: { capture: Capture }) {
	const { t } = useMessages(onceMessages);
	const series = capture.frames.series[0]!;
	return (
		<table className={styles.counts}>
			<caption>
				{series.label} · {t("count", series.samples.length, series.stepMs / 1000)}
			</caption>
			<thead>
				<tr>
					<th scope="col">{t("minute")}</th>
					<th scope="col">{t("counts")}</th>
				</tr>
			</thead>
			<tbody>
				{series.samples.map(({ at, value }) => (
					<tr key={at}>
						<th scope="row">
							<time dateTime={new Date(at).toISOString()}>{instant(at).slice(0, 16)}</time>
						</th>
						<td>{value}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

// Never carry the checkbox across a new plan, a change of destination or a return from Keep private.
function Confirm({ sharing, back, proceed }: { sharing: boolean; back: () => void; proceed: () => void }) {
	const { t } = useMessages(onceMessages);
	const [confirmed, setConfirmed] = useState(false);
	return (
		<>
			<RowList>
				<CheckRow
					label={t(sharing ? "checkSave" : "checkRead")}
					description={t(sharing ? "saveHelp" : "readHelp")}
					checked={confirmed}
					onChange={setConfirmed}
				/>
			</RowList>
			<div className={styles.actions}>
				<Button hierarchy="tertiary" onClick={back}>
					{t(sharing ? "keep" : "deny")}
				</Button>
				<Button hierarchy="primary" disabled={!confirmed} onClick={() => confirmed && proceed()}>
					{t(sharing ? "save" : "approve")}
				</Button>
			</div>
		</>
	);
}
