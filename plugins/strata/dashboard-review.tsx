// Registration binds named aliases to actual server operations. Approval is a separate, expiring decision.
import { Button, Stack } from "@earendil-works/elanor-react";
import { CheckRow, RowList, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { DashboardPlan } from "./contract.ts";
import { dashboardMessages } from "./dashboard-messages.ts";
import styles from "./dashboard.module.css";
import { period } from "./inspection.ts";
import { onceMessages } from "./once-messages.ts";
import preview from "./once.module.css";
import { Consent, Time } from "./preview-details.tsx";
import { dashboardArgs, dashboardWindow } from "./source/dashboard-args.ts";
import type { DashboardBinding, DashboardSource } from "./source/dashboard-recipe.ts";

export type Destination = { boardName: string; sessionPath: string; home: string; base: number };
export type NamedSource = DashboardSource & { name: string };
export function example({ recipe }: DashboardBinding, now: number) {
	try {
		const window = dashboardWindow(recipe.minutes, now);
		const args = recipe.panels.map((panel) => JSON.stringify(dashboardArgs(panel, window, recipe.filters), null, 2));
		return { window, args };
	} catch {
		return;
	}
}
export type Example = NonNullable<ReturnType<typeof example>>;

export function SourceName({ source }: { source: DashboardSource & { name?: string } }) {
	return (
		<span className={styles.identity}>
			<code dir="ltr">{source.alias}</code>
			<span aria-hidden="true">→</span>
			{source.name && <bdi>{source.name}</bdi>}
			<code dir="ltr">{source.source}</code>
			<span aria-hidden="true">/</span>
			<code dir="ltr">{source.tool}</code>
		</span>
	);
}

export function cycles(seconds: number) {
	return seconds ? 3600 / seconds : 1;
}

export function ReviewDashboard({
	place,
	binding,
	sources,
	expanded,
	plan,
	cancel,
	confirm,
	saving = false,
	proposal = false,
	error = false,
}: {
	place: Destination;
	binding: DashboardBinding;
	sources: NamedSource[];
	expanded: Example;
	plan?: DashboardPlan;
	cancel: () => void;
	confirm: () => void;
	saving?: boolean;
	proposal?: boolean;
	error?: boolean;
}) {
	const { t } = useMessages(dashboardMessages);
	const [trusted, trust] = useState<string[]>([]);
	const { recipe } = binding;
	const pairs = new Map(
		sources.map((source) => [JSON.stringify([source.source, source.tool, source.fingerprint]), source]),
	);
	const ready = Array.from(pairs.keys()).every((key) => trusted.includes(key));
	return (
		<Stack gap="medium" className={preview.sheet}>
			<h3 className={preview.title}>{recipe.title}</h3>
			<p>{plan ? t("permission") : t(proposal ? "proposalStorage" : "storage")}</p>
			<DashboardDetails {...{ place, binding, sources, expanded, plan }} />
			{plan ? (
				<>
					{recipe.refresh !== 0 && <p>{t("automatic")}</p>}
					<p>{t("privacy")}</p>
					<Consent
						label={t("confirm")}
						description={t("confirmHelp")}
						cancel={t("deny")}
						action={t(recipe.refresh ? "start" : "run")}
						back={cancel}
						proceed={confirm}
					/>
				</>
			) : (
				<>
					<p>{t("trustHelp")}</p>
					<RowList>
						{Array.from(pairs, ([key, source]) => (
							<CheckRow
								key={key}
								label={t("trust")}
								description={<SourceName source={source} />}
								checked={trusted.includes(key)}
								disabled={saving}
								onChange={(checked) =>
									trust((current) => (checked ? [...current, key] : current.filter((value) => value !== key)))
								}
							/>
						))}
					</RowList>
					{error && <p role="alert">{t("saveError")}</p>}
					<div className={preview.actions}>
						<Button hierarchy="tertiary" onClick={cancel} disabled={saving}>
							{t("cancel")}
						</Button>
						<Button
							hierarchy="primary"
							pending={saving}
							disabled={!ready || saving}
							onClick={() => ready && confirm()}
						>
							{t("save")}
						</Button>
					</div>
				</>
			)}
		</Stack>
	);
}

export function DashboardDetails({
	place,
	binding,
	sources,
	expanded,
	plan,
	automatic = false,
}: {
	place: Destination;
	binding: DashboardBinding;
	sources: (DashboardSource & { name?: string })[];
	expanded: Example;
	plan?: DashboardPlan;
	automatic?: boolean;
}) {
	const { t } = useMessages(dashboardMessages);
	const common = useMessages(onceMessages);
	const { recipe } = binding;
	const count = recipe.panels.length;
	const maximum = cycles(recipe.refresh);
	return (
		<>
			<dl className={preview.facts}>
				<dt>{t("scope")}</dt>
				<dd>
					<bdi>{place.sessionPath}</bdi>
					<br />
					<code dir="ltr">{binding.session}</code>
				</dd>
				<dt>{t("board")}</dt>
				<dd>
					<bdi>{place.boardName}</bdi> · {common.t("revision", place.base)}
				</dd>
				<dt>{t("sources")}</dt>
				<dd>
					{sources.map((source) => (
						<div key={source.alias}>
							<SourceName source={source} />
							<span className={styles.hint}>
								{t("toolVersion")} · <code dir="ltr">{source.fingerprint}</code>
							</span>
						</div>
					))}
				</dd>
				{recipe.filters.length > 0 && (
					<>
						<dt>{t("filters")}</dt>
						<dd>
							{recipe.filters.map((f) => (
								<div key={f.name}>
									<bdi>{f.label}</bdi> ·{" "}
									<code dir="ltr">
										{f.name} = {f.value}
									</code>
								</div>
							))}
						</dd>
					</>
				)}
				<dt>{t("policy")}</dt>
				<dd>
					{t("period", recipe.minutes)} · {recipe.refresh ? t("interval", recipe.refresh) : t("manual")}
				</dd>
				<dt>{t("example")}</dt>
				<dd>{period(expanded.window)}</dd>
				{(plan || automatic) && (
					<>
						<dt>{common.t("cost")}</dt>
						<dd>
							{t("limits", count, maximum, count * maximum, (plan?.timeoutMs ?? 30000) / 1000)} {t("cost")}
						</dd>
						{plan && (
							<>
								<dt>{common.t("expires")}</dt>
								<dd>
									<Time at={plan.expiresAt} />
								</dd>
							</>
						)}
					</>
				)}
			</dl>
			<p>{t("relative")}</p>
			{recipe.panels.map((panel, i) => (
				<section className={styles.query} key={panel.id}>
					<h4 className={preview.title}>
						{i + 1}. <bdi>{panel.title}</bdi> · <code dir="ltr">{panel.source}</code>
					</h4>
					<details>
						<summary>{t("template")}</summary>
						<pre dir="ltr">{JSON.stringify(panel.query, null, 2)}</pre>
					</details>
					<span className={styles.hint}>{t("args")}</span>
					<pre dir="ltr">{expanded.args[i]}</pre>
				</section>
			))}
		</>
	);
}
