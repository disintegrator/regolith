// Presentation shared by two separate consent flows, never their actions or private receipts.
import { Button } from "@earendil-works/elanor-react";
import { CheckRow, locatedThing, RowList, useLocate, useMessages, useNames } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { Props } from "./board-view.tsx";
import type { OncePlan } from "./contract.ts";
import { instant } from "./inspection.ts";
import type { Capture, Series } from "./model.ts";
import { onceMessages } from "./once-messages.ts";
import styles from "./once.module.css";

export function usePreviewBoard({ workspace, thing }: Pick<Props, "workspace" | "thing">, plan: OncePlan) {
	const names = useNames();
	const { t } = useMessages(onceMessages);
	const location = useLocate({ kind: "thing", workspace, thing });
	const row = locatedThing(location);
	if (location.kind === "loading" || location.kind === "failed") return location;
	// An inherited board belongs to its own home, not the place it was opened through.
	const path = location.kind === "ready" ? location.path : [];
	const home = path.findIndex((p) => p.workspace === plan.home);
	if (!row?.letIn || !row.available || row.thing !== plan.board || (row.from ?? workspace) !== plan.home || home < 0)
		return { kind: "failed" as const, error: t("unavailable") };
	const name = [
		...path.slice(0, home + 1).map((p) => names.place(p.kind, p.name)),
		names.thing(row.kind, row.name),
	].join(" › ");
	return { kind: "ready" as const, name };
}

export function Time({ at }: { at: number }) {
	return <time dateTime={new Date(at).toISOString()}>{instant(at)} UTC</time>;
}

export function Scope({ plan }: { plan: OncePlan }) {
	const { t } = useMessages(onceMessages);
	return (
		<>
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
		</>
	);
}

// Never show an empty, partial or out-of-window aggregate as a completed read.
export function completeCounts(plan: OncePlan, { frames }: Capture): Series | undefined {
	const series = frames.series[0];
	if (
		frames.truncated ||
		frames.series.length !== 1 ||
		!series ||
		series.stepMs !== plan.stepMs ||
		series.samples.length !== plan.buckets ||
		series.samples.some(
			({ at, value }, i) =>
				at !== plan.window.from + i * plan.stepMs ||
				value === null ||
				!Number.isInteger(value) ||
				value < 0 ||
				value > 1_000_000,
		)
	)
		return;
	return series;
}

/** One complete series. No selection, pagination or hidden records. */
export function Counts({ series, label }: { series: Series; label?: string }) {
	const { t } = useMessages(onceMessages);
	return (
		<table className={styles.counts}>
			<caption>
				{label ?? series.label} · {t("count", series.samples.length, series.stepMs / 1000)}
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

export function Consent({
	label,
	description,
	cancel,
	action,
	back,
	proceed,
}: {
	label: string;
	description: string;
	cancel: string;
	action: string;
	back: () => void;
	proceed: () => void;
}) {
	const [confirmed, setConfirmed] = useState(false);
	return (
		<>
			<RowList>
				<CheckRow label={label} description={description} checked={confirmed} onChange={setConfirmed} />
			</RowList>
			<div className={styles.actions}>
				<Button hierarchy="tertiary" onClick={back}>
					{cancel}
				</Button>
				<Button hierarchy="primary" disabled={!confirmed} onClick={() => confirmed && proceed()}>
					{action}
				</Button>
			</div>
		</>
	);
}
