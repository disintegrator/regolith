import { Button, Input, Radio, SelectionControlAndLabel, Stack } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { McpPlan } from "./contract.ts";
import { instant } from "./inspection.ts";
import { mcpMessages } from "./mcp-messages.ts";
import styles from "./mcp.module.css";
import type { Series } from "./model.ts";
import { onceMessages } from "./once-messages.ts";
import preview from "./once.module.css";
import { Consent, Time } from "./preview-details.tsx";
import { datadogOptions, validDatabase } from "./source/datadog-template.ts";

export type Source = { id: string; name: string };
export type Details =
	| { kind: "review"; plan: McpPlan }
	| { kind: "result"; plan: McpPlan; samples: Series["samples"]; captured: number };

function Heading({ text }: { text: string }) {
	const title = useRef<HTMLHeadingElement>(null);
	useLayoutEffect(() => title.current?.focus(), []);
	return (
		<h3 ref={title} tabIndex={-1} className={preview.title}>
			{text}
		</h3>
	);
}

function Server({ name, id }: Source) {
	return (
		<span className={styles.server}>
			{name && <bdi>{name}</bdi>}
			<code dir="ltr">{id}</code>
		</span>
	);
}

// The database exists only in this form and in the exact plan prepared from it. Never default even a single server.
export function ChooseSource({
	sessionPath,
	sources,
	prepare,
	close,
}: {
	sessionPath: string;
	sources: Source[];
	prepare: (source: Source, database: string) => void;
	close: () => void;
}) {
	const { t } = useMessages(mcpMessages);
	const [chosen, select] = useState("");
	const [database, enter] = useState("");
	const hint = useId();
	const selected = sources.find((source) => source.id === chosen);
	const valid = validDatabase(database);
	const invalid = database.length > 0 && !valid;
	return (
		<>
			<Heading text={t("setup")} />
			<dl className={preview.facts}>
				<dt>{t("session")}</dt>
				<dd>
					<bdi>{sessionPath}</bdi>
				</dd>
			</dl>
			<Radio.Group aria-label={t("server")} value={chosen} onValueChange={select}>
				<Stack gap="small">
					{sources.map((source) => (
						<SelectionControlAndLabel
							key={source.id}
							control={
								<Radio.Root value={source.id}>
									<Radio.Indicator />
								</Radio.Root>
							}
						>
							<Server {...source} />
						</SelectionControlAndLabel>
					))}
				</Stack>
			</Radio.Group>
			<Stack gap="xSmall">
				<label className={styles.database}>
					{t("database")}
					<Input
						data-sensitive=""
						dir="ltr"
						autoCapitalize="none"
						autoCorrect="off"
						autoComplete="off"
						spellCheck={false}
						placeholder="project:instance"
						aria-invalid={invalid}
						aria-describedby={hint}
						value={database}
						onValueChange={enter}
					/>
				</label>
				<p id={hint} className={invalid ? styles.invalid : styles.note}>
					{t("hint")} {invalid && t("invalid")}
				</p>
			</Stack>
			<p>{t("fixed")}</p>
			<div className={preview.actions}>
				<Button hierarchy="tertiary" onClick={close}>
					{t("close")}
				</Button>
				<Button
					hierarchy="primary"
					disabled={!selected || !valid}
					onClick={() => selected && valid && prepare(selected, database)}
				>
					{t("prepare")}
				</Button>
			</div>
		</>
	);
}

export function QueryReview({
	step,
	sessionPath,
	boardName,
	close,
	approve,
}: {
	step: Details;
	sessionPath: string;
	boardName: string;
	close: () => void;
	approve: (plan: McpPlan) => void;
}) {
	const { plan, kind } = step;
	const { t } = useMessages(mcpMessages);
	const common = useMessages(onceMessages);
	return (
		<>
			<Heading text={t(kind)} />
			{kind === "review" && <p>{t("authority")}</p>}
			<dl className={preview.facts}>
				<dt>{t("session")}</dt>
				<dd>
					<bdi>{sessionPath}</bdi>
				</dd>
				<dt>{t("server")}</dt>
				<dd>
					<Server id={plan.source} name={plan.name} />
					{kind === "review" && <span className={styles.note}>{t("ready")}</span>}
				</dd>
				<dt>{t("database")}</dt>
				<dd>
					<code className={styles.literal} dir="ltr">
						{plan.database}
					</code>
				</dd>
				{kind === "review" && (
					<>
						<dt>{common.t("board")}</dt>
						<dd>
							<bdi>{boardName}</bdi> · {common.t("revision", plan.base)}
						</dd>
						<dt>{t("tool")}</dt>
						<dd>
							<code className={styles.literal}>{plan.tool}</code>
						</dd>
						<dt>{t("query")}</dt>
						<dd>
							<code className={styles.literal} dir="ltr">
								{plan.query}
							</code>
						</dd>
						<dt>{t("options")}</dt>
						<dd>
							<code className={styles.literal} dir="ltr">
								{JSON.stringify(datadogOptions, null, 2)}
							</code>
						</dd>
					</>
				)}
				<dt>{common.t("start")}</dt>
				<dd>
					<Time at={plan.window.from} />
				</dd>
				<dt>{common.t("end")}</dt>
				<dd>
					<Time at={plan.window.to} />
					<br />
					{t("interval")} {kind === "review" && t("availability")}
				</dd>
				{kind === "review" ? (
					<>
						<dt>{common.t("cost")}</dt>
						<dd>
							{t("attempt")}
							<br />
							{t("limits", plan.timeoutMs / 1000, plan.bytes)}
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
				<dt>{common.t("expires")}</dt>
				<dd>
					<Time at={plan.expiresAt} />
				</dd>
			</dl>
			<p>{t("privacy")}</p>
			{kind === "review" ? (
				<Consent
					key={JSON.stringify([sessionPath, boardName])}
					label={t("confirm")}
					description={t("help")}
					cancel={common.t("deny")}
					action={t("approve")}
					back={close}
					proceed={() => approve(plan)}
				/>
			) : (
				<>
					<Connections samples={step.samples} />
					<div className={preview.actions}>
						<Button onClick={close}>{t("discard")}</Button>
					</div>
				</>
			)}
		</>
	);
}

// A single scale across the table; the exact number remains the accessible value. Gaps have no bar.
function Connections({ samples }: { samples: Series["samples"] }) {
	const { t } = useMessages(mcpMessages);
	const common = useMessages(onceMessages);
	const reported = samples.flatMap(({ value }) => (value === null ? [] : [value]));
	const max = Math.max(1, ...reported);
	const note = useId();
	const gaps = reported.length !== samples.length;
	return (
		<>
			<table className={preview.counts} aria-describedby={gaps ? note : undefined}>
				<caption>{t("coverage", reported.length, samples.length)}</caption>
				<thead>
					<tr>
						<th scope="col">{common.t("minute")}</th>
						<th scope="col">{t("metric")}</th>
					</tr>
				</thead>
				<tbody>
					{samples.map(({ at, value }) => (
						<tr key={at}>
							<th scope="row">
								<time dateTime={new Date(at).toISOString()}>{instant(at).slice(0, 16)}</time>
							</th>
							<td>
								{value === null ? (
									<span className={styles.note}>{t("missing")}</span>
								) : (
									<div className={styles.reading}>
										<span aria-hidden="true">
											<span className={styles.bar} style={{ width: `${(100 * value) / max}%` }} />
										</span>
										<span>{value}</span>
									</div>
								)}
							</td>
						</tr>
					))}
				</tbody>
			</table>
			{gaps && (
				<p className={styles.note} id={note}>
					{t("gaps")} {samples.at(-1)?.value === null && t("recent")}
				</p>
			)}
		</>
	);
}
