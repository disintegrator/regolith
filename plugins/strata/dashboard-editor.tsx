import { Button, Input, TextArea } from "@earendil-works/elanor-react";
import {
	AddIcon,
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	CloseIcon,
	DeleteIcon,
	DownloadIcon,
	UploadFileIcon,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { Action } from "./action.tsx";
import { authorMessages } from "./author-messages.ts";
import { dashboardEditorMessages } from "./dashboard-editor-messages.ts";
import styles from "./dashboard-editor.module.css";
import { safeFormula } from "./source/dashboard-formula.ts";
import { dashboardImportLimit, exportDashboard, importDashboard } from "./source/dashboard-import.ts";
import {
	dashboardLimits,
	type DashboardPanel,
	type DashboardPresentation,
	validPresentation,
	type DashboardQuery,
	type DashboardRecipe,
	validPanel,
	safePath,
	validFilters,
	validArguments,
	validRecipe,
} from "./source/dashboard-recipe.ts";

const sensitive = {
	"data-sensitive": "",
	autoCapitalize: "none",
	autoCorrect: "off",
	autoComplete: "off",
	spellCheck: false,
};
const units = ["ms", "s", "bytes", "count", "%", "per-second", "scalar"] as const;
const aggregations = [
	"last",
	"avg",
	"min",
	"max",
	"sum",
	"count",
	"p50",
	"p75",
	"p90",
	"p95",
	"p99",
	"rate",
	"difference",
	"ratio",
] as const;
const options = <V extends string>(values: readonly V[]) => values.map((value) => ({ value, label: value }));

function initialQuery(kind: DashboardQuery["kind"]): DashboardQuery {
	return kind === "datadog"
		? { kind, query: "" }
		: { kind, args: '{"from":"${from}","to":"${to}"}', rows: "", time: "time", value: "value", timestamp: "ms" };
}
function initialPanel(panels: DashboardPanel[], source: string): DashboardPanel {
	let n = 1;
	while (panels.some((p) => p.id === `panel${n}`)) n++;
	const kind = panels.find((p) => p.source === source)?.query.kind ?? "json";
	return {
		id: `panel${n}`,
		title: "",
		source,
		unit: "scalar",
		aggregation: "last",
		display: "line",
		query: initialQuery(kind),
	};
}
export function emptyRecipe(): DashboardRecipe {
	return { version: 1, title: "", minutes: 15, refresh: 0, filters: [], panels: [initialPanel([], "main")] };
}

function Field({
	label,
	value,
	limit,
	change,
	rows,
}: {
	label: string;
	value: string;
	limit: number;
	change: (value: string) => void;
	rows?: number;
}) {
	// Never silently shorten a pasted metric, filter value or alias to a different valid query.
	const { t } = useMessages(dashboardEditorMessages);
	const tooLong = value.length > limit;
	const props = { ...sensitive, value, onValueChange: change, "aria-invalid": tooLong };
	return (
		<label className={styles.field}>
			{label}
			{rows ? <TextArea monospace rows={rows} {...props} /> : <Input {...props} />}
			{tooLong && <span role="alert">{t("length", limit)}</span>}
		</label>
	);
}

function jsonObject(text: string) {
	try {
		const obj: unknown = JSON.parse(text);
		return !!obj && typeof obj === "object" && !Array.isArray(obj);
	} catch {
		return false;
	}
}

function Query({
	query: q,
	change,
	filters,
}: {
	filters: DashboardRecipe["filters"];
	query: DashboardQuery;
	change: (q: DashboardQuery) => void;
}) {
	const { t } = useMessages(dashboardEditorMessages);
	if (q.kind === "datadog")
		return (
			<>
				<Field
					label={t("query")}
					rows={3}
					limit={2048}
					value={q.query}
					change={(query) => change({ ...q, query })}
				/>
				<Field
					label={t("formula")}
					limit={512}
					value={q.formula ?? ""}
					change={(formula) => change(formula ? { ...q, formula } : { kind: q.kind, query: q.query })}
				/>
				<RowNote>{t("formulaHint")}</RowNote>
				{q.formula && !safeFormula(q.formula) && <span role="alert">{t("badFormula")}</span>}
			</>
		);
	const { series, label, ...base } = q;
	return (
		<>
			<Field label={t("args")} rows={4} limit={8192} value={q.args} change={(args) => change({ ...q, args })} />
			{!jsonObject(q.args) ? (
				<span role="alert">{t("invalidJson")}</span>
			) : (
				validFilters(filters) && !validArguments(q.args, filters) && <span role="alert">{t("badArgs")}</span>
			)}
			<RowNote>
				{t("timeHint")} {t("restrictions")}
			</RowNote>
			<RowHeading>{t("mapping")}</RowHeading>
			<RowNote>{t("paths")}</RowNote>
			{(q.time === q.value ||
				!safePath(q.time) ||
				!safePath(q.value) ||
				[series, label, q.rows].some((path) => path && !safePath(path))) && (
				<span role="alert">{t("badPath")}</span>
			)}
			<RowList>
				<SwitchRow
					label={t("nested")}
					checked={series !== undefined}
					onChange={(active) =>
						change({ ...base, ...(label ? { label } : {}), ...(active ? { series: "" } : {}) })
					}
				/>
				<PickRow
					label={t("timestamp")}
					value={q.timestamp}
					options={[
						{ value: "ms", label: t("ms") },
						{ value: "s", label: t("s") },
						{ value: "iso", label: "ISO 8601" },
					]}
					onPick={(timestamp) => change({ ...q, timestamp })}
				/>
			</RowList>
			<div className={styles.grid}>
				{series !== undefined && (
					<Field
						label={t("nestedPath")}
						limit={256}
						value={series}
						change={(series) => change({ ...q, series })}
					/>
				)}
				<Field label={t("rows")} limit={256} value={q.rows} change={(rows) => change({ ...q, rows })} />
				<Field
					label={t("seriesLabel")}
					limit={256}
					value={label ?? ""}
					change={(label) =>
						change({ ...base, ...(series !== undefined ? { series } : {}), ...(label ? { label } : {}) })
					}
				/>
				<Field label={t("time")} limit={256} value={q.time} change={(time) => change({ ...q, time })} />
				<Field label={t("value")} limit={256} value={q.value} change={(value) => change({ ...q, value })} />
			</div>
		</>
	);
}

type EditorProps = {
	presentation?: DashboardPresentation;
	recipe: DashboardRecipe;
	onChange: (recipe: DashboardRecipe) => void;
	onStaging?: (active: boolean) => void;
	onImport?: (presentation?: DashboardPresentation) => void;
};
type Stage = "import" | "export" | "alias" | "kind";

// Staged text never changes a recipe until an explicit replacement. Leave execution
// and storage to the parent, which disables both while a replacement is pending.
function Transfer({
	recipe,
	presentation,
	mode,
	close,
	replace,
}: {
	recipe: DashboardRecipe;
	presentation?: DashboardPresentation;
	mode: "import" | "export";
	close: () => void;
	replace: (recipe: DashboardRecipe, presentation?: DashboardPresentation) => void;
}) {
	const { t, locale } = useMessages(dashboardEditorMessages);
	const language = locale?.startsWith("de") ? "de" : "en";
	const [text, setText] = useState("");
	const [checked, setChecked] = useState<ReturnType<typeof importDashboard>>();
	const [error, setError] = useState("");
	function check() {
		try {
			setChecked(importDashboard(text, language));
		} catch (e) {
			setError(e instanceof Error ? e.message : t("invalid"));
		}
	}
	if (mode === "export") {
		let output: string | undefined;
		try {
			output = exportDashboard(recipe, language, presentation);
		} catch {
			/* Refuse instead of rendering raw input. */
		}
		return (
			<>
				<RowNote>{t("share")}</RowNote>
				{output ? (
					<label className={styles.field}>
						{t("portable")}
						<TextArea {...sensitive} monospace rows={10} readOnly value={output} />
					</label>
				) : (
					<div role="alert">{t("invalid")}</div>
				)}
				<Action label={t("close")} onClick={close}>
					<CloseIcon />
				</Action>
			</>
		);
	}
	return (
		<>
			<RowNote>{t("transfer")}</RowNote>
			<label className={styles.field}>
				{t("paste")}
				<TextArea
					{...sensitive}
					monospace
					rows={8}
					value={text}
					onValueChange={(value) => {
						setText(value);
						setChecked(undefined);
						setError("");
					}}
				/>
			</label>
			{text.length > dashboardImportLimit && <div role="alert">{t("large")}</div>}
			{error && <div role="alert">{error}</div>}
			{checked && (
				<div role="status">
					<strong>
						<bdi>{checked.recipe.title}</bdi>
					</strong>{" "}
					· {t("summary", checked.recipe.panels.length)}
					{(presentation || checked.presentation) && (
						<p>
							{t(
								"replacement",
								checked.presentation?.views?.length ?? 0,
								checked.presentation?.sourceHints?.length ?? 0,
							)}
						</p>
					)}
					<ol>
						{checked.recipe.panels.map((p) => (
							<li key={p.id}>
								<bdi>{p.title}</bdi> · <code>{p.source}</code> · {p.query.kind}
							</li>
						))}
					</ol>
					{checked.warnings.map((warning, i) => (
						<p key={i}>{warning}</p>
					))}
				</div>
			)}
			<div className={styles.tools}>
				<Button hierarchy="tertiary" onClick={close}>
					{t("cancel")}
				</Button>
				{checked ? (
					<Button onClick={() => replace(checked.recipe, checked.presentation)}>{t("replace")}</Button>
				) : (
					<Button disabled={!text.trim() || text.length > dashboardImportLimit} onClick={check}>
						{t("check")}
					</Button>
				)}
			</div>
		</>
	);
}

function Filters({ recipe, onChange }: EditorProps) {
	const { t } = useMessages(dashboardEditorMessages);
	const { filters } = recipe;
	return (
		<>
			<div className={styles.tools}>
				<RowHeading>{t("filters")}</RowHeading>
				<Button
					disabled={filters.length >= 8}
					onClick={() => onChange({ ...recipe, filters: [...filters, { name: "", label: "", value: "" }] })}
				>
					{t("addFilter")}
				</Button>
			</div>
			{!!filters.length && <RowNote>{t("filterHint")}</RowNote>}
			{!validFilters(filters) && <span role="alert">{t("badFilter")}</span>}
			{filters.map((filter, index) => (
				<div key={index} className={styles.grid}>
					{(["name", "label", "literal"] as const).map((field) => {
						const key = field === "literal" ? "value" : field;
						return (
							<Field
								key={key}
								label={t(field)}
								limit={{ name: 32, label: 120, value: 96 }[key]}
								value={filter[key]}
								change={(value) =>
									onChange({ ...recipe, filters: filters.with(index, { ...filter, [key]: value }) })
								}
							/>
						);
					})}
					<Button
						hierarchy="tertiary"
						onClick={() => onChange({ ...recipe, filters: filters.toSpliced(index, 1) })}
					>
						{t("removeFilter")}
					</Button>
				</div>
			))}
		</>
	);
}

export function DashboardEditor({ recipe, presentation, onChange, onStaging, onImport }: EditorProps) {
	const { t } = useMessages(dashboardEditorMessages);
	const common = useMessages(authorMessages);
	const [selected, select] = useState<string>();
	const [stage, setStage] = useState<Stage>();
	const [alias, setAlias] = useState("");
	const staging = (next?: Stage) => {
		setStage(next);
		setAlias("");
		onStaging?.(next !== undefined);
	};
	const { panels } = recipe;
	const index = Math.max(
		0,
		panels.findIndex((p) => p.id === selected),
	);
	const panel = panels[index]!;
	const aliases = [...new Set(panels.map((p) => p.source))];
	const [blocked, block] = useState(false);
	const patch = (edits: Partial<DashboardRecipe>) => {
		const next = { ...recipe, ...edits };
		if (presentation && !validPresentation(next, presentation)) {
			block(true);
			return false;
		}
		block(false);
		onChange(next);
		return true;
	};
	const change = (edits: Partial<DashboardPanel>) => patch({ panels: panels.with(index, { ...panel, ...edits }) });
	const move = (delta: number) => {
		select(panel.id);
		patch({ panels: panels.toSpliced(index, 1).toSpliced(index + delta, 0, panel) });
	};
	const validAlias =
		/^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/.test(alias) &&
		!aliases.includes(alias) &&
		!Object.hasOwn(Object.prototype, alias) &&
		alias !== "prototype";
	if (stage)
		return (
			<div data-sensitive="" className={styles.editor}>
				<RowNote>{t("privacy")}</RowNote>
				{stage === "import" || stage === "export" ? (
					<Transfer
						recipe={recipe}
						presentation={presentation}
						mode={stage}
						close={() => staging()}
						replace={(next, metadata) => {
							block(false);
							onImport?.(metadata);
							select(undefined);
							onChange(next);
							staging();
						}}
					/>
				) : (
					<>
						{stage === "alias" ? (
							<>
								<Field label={t("aliasName")} value={alias} limit={32} change={setAlias} />
								<RowNote>{t("aliasHelp")}</RowNote>
							</>
						) : (
							<RowNote>{t("reset")}</RowNote>
						)}
						<div className={styles.tools}>
							<Button onClick={() => staging()}>{t("cancel")}</Button>
							{stage === "alias" ? (
								<Button
									disabled={!validAlias}
									onClick={() => {
										change({ source: alias });
										staging();
									}}
								>
									{t("applyAlias")}
								</Button>
							) : (
								<Button
									onClick={() => {
										change({ query: initialQuery(panel.query.kind === "json" ? "datadog" : "json") });
										staging();
									}}
								>
									{t("change")}
								</Button>
							)}
						</div>
					</>
				)}
			</div>
		);
	const { group, ...ungrouped } = panel;
	const valid = validRecipe(recipe) && (!presentation || validPresentation(recipe, presentation));
	return (
		<div data-sensitive="" className={styles.editor}>
			<div className={styles.tools}>
				<Action label={t("import")} onClick={() => staging("import")}>
					<UploadFileIcon />
				</Action>
				<Action label={t("export")} disabled={!valid} onClick={() => staging("export")}>
					<DownloadIcon />
				</Action>
			</div>
			<RowNote>{t("privacy")}</RowNote>
			<Field label={t("title")} value={recipe.title} limit={120} change={(title) => patch({ title })} />
			<RowList>
				<PickRow
					label={t("window")}
					value={String(recipe.minutes)}
					options={[15, 30, 60].map((n) => ({ value: String(n), label: t("minutes", n) }))}
					onPick={(m) => patch({ minutes: m === "15" ? 15 : m === "30" ? 30 : 60 })}
				/>
				<PickRow
					label={t("refresh")}
					value={String(recipe.refresh)}
					options={[
						{ value: "0", label: t("manual") },
						{ value: "60", label: t("everyMinute") },
						{ value: "300", label: t("everyFive") },
					]}
					onPick={(s) => patch({ refresh: s === "0" ? 0 : s === "60" ? 60 : 300 })}
				/>
			</RowList>
			<Filters recipe={recipe} onChange={onChange} />
			<RowHeading>{common.t("panels")}</RowHeading>
			<div className={styles.tools}>
				{panels.map((p, i) => (
					<Button
						key={p.id}
						aria-pressed={index === i}
						hierarchy={index === i ? "secondary" : "tertiary"}
						onClick={() => select(p.id)}
					>
						<span className={styles.caption}>
							{i + 1} · <bdi>{p.title || t("untitled")}</bdi>
							{!validPanel(p, recipe.filters) && " !"}
						</span>
					</Button>
				))}
				<Action
					label={t("add")}
					disabled={panels.length >= dashboardLimits.panels}
					onClick={() => {
						const next = initialPanel(panels, panel.source);
						if (patch({ panels: [...panels, next] })) select(next.id);
					}}
				>
					<AddIcon />
				</Action>
			</div>
			<div className={styles.tools}>
				<span role="status">{t("position", index + 1, panels.length)}</span>
				<Action label={common.t("up")} disabled={!index} onClick={() => move(-1)}>
					<ArrowUpwardIcon />
				</Action>
				<Action label={common.t("down")} disabled={index === panels.length - 1} onClick={() => move(1)}>
					<ArrowDownwardIcon />
				</Action>
				<Action
					label={t("remove")}
					disabled={panels.length === 1}
					onClick={() => {
						if (!patch({ panels: panels.toSpliced(index, 1) })) return;
						select(panels[index + 1]?.id ?? panels[index - 1]?.id);
					}}
				>
					<DeleteIcon />
				</Action>
			</div>
			{blocked && <div role="alert">{t("blocked")}</div>}
			<div className={styles.grid}>
				<Field label={common.t("title")} limit={120} value={panel.title} change={(title) => change({ title })} />
				<Field
					label={t("group")}
					limit={120}
					value={group ?? ""}
					change={(value) => patch({ panels: panels.with(index, value ? { ...panel, group: value } : ungrouped) })}
				/>
			</div>
			<Field
				label={common.t("description")}
				limit={400}
				value={panel.description ?? ""}
				change={(description) => change({ description })}
			/>
			<RowList>
				<PickRow
					label={common.t("display")}
					value={panel.display}
					options={(["line", "points", "value"] as const).map((value) => ({ value, label: common.t(value) }))}
					onPick={(display) => change({ display })}
				/>
				<PickRow
					label={t("unit")}
					value={panel.unit}
					options={options(units)}
					onPick={(unit) => change({ unit })}
				/>
				<PickRow
					label={t("aggregation")}
					value={panel.aggregation}
					options={options(aggregations)}
					onPick={(aggregation) => change({ aggregation })}
				/>
			</RowList>
			<RowNote>{t("metadata")}</RowNote>
			<RowList>
				<PickRow
					label={t("alias")}
					value={panel.source}
					options={options(aliases)}
					onPick={(source) => change({ source })}
				/>
				<PickRow
					label={t("kind")}
					value={panel.query.kind}
					options={[
						{ value: "json", label: "JSON" },
						{ value: "datadog", label: "Datadog" },
					]}
					onPick={(kind) => {
						if (kind !== panel.query.kind) staging("kind");
					}}
				/>
			</RowList>
			<div className={styles.tools}>
				<Action label={t("newAlias")} onClick={() => staging("alias")}>
					<AddIcon />
				</Action>
			</div>
			{panels.some((p) => p.source === panel.source && p.query.kind !== panel.query.kind) && (
				<div role="alert">{t("conflict")}</div>
			)}
			<Query filters={recipe.filters} query={panel.query} change={(query) => change({ query })} />
			{!valid && <RowNote>{t("invalid")}</RowNote>}
		</div>
	);
}
