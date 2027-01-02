import { Button, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import {
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	DeleteIcon,
	LayersIcon,
	RefreshIcon,
	ErrorLine,
	InputRow,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SheetFrame,
	SwitchRow,
	useAction,
	useMessages,
	useSheet,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { useState } from "react";
import {
	bindingFor,
	sourceLabel,
	changePanel,
	definitionOf,
	differences,
	type Draft,
	type Part,
	panelField,
	fields,
} from "./authoring.ts";
import { Action } from "./action.tsx";
import { authorMessages } from "./author-messages.ts";
import styles from "./author.module.css";
import type { BoardProps } from "./catalog.tsx";
import { Key, type Manifest, type Panel } from "./model.ts";
import { preview, validateDefinition } from "./planner.ts";

type Version = Pick<Manifest, "revision" | "definition">;
type Editing = { edit: NonNullable<BoardProps["held"]["can"]["edit"]>; current: Version };

/** The permission gates this component, including ownership of its sheet. */
export function EditDefinition(props: Editing) {
	const sheet = useSheet();
	const { t } = useMessages(authorMessages);
	return (
		<>
			<Button aria-haspopup="dialog" onClick={() => sheet.open("edit")}>
				{t("edit")}
			</Button>
			{sheet.isOpen("edit") && (
				<SheetFrame title={t("edit")} onClose={sheet.close}>
					<Editor {...props} />
				</SheetFrame>
			)}
		</>
	);
}

function Editor({ edit, current }: Editing) {
	const { t } = useMessages(authorMessages);
	const action = useAction(edit);
	// A live manifest update is never the base of somebody else's draft.
	const [base, setBase] = useState<Version>(current);
	const [draft, setDraft] = useState(() => fields(current.definition));
	const [review, setReview] = useState(false);
	const [answer, setAnswer] = useState<Version>();
	const [saved, setSaved] = useState<number>();
	const latest = answer && answer.revision > current.revision ? answer : current;
	const stale = latest.revision !== base.revision;
	const definition = definitionOf(draft);
	const problem = definition ? validateDefinition(definition) : t("invalid");
	const diff = problem === undefined && definition ? differences(latest.definition, definition) : [];
	const load = (version: Version) => {
		setBase(version);
		setDraft(fields(version.definition));
		setReview(false);
		setSaved(undefined);
	};
	const save = async () => {
		if (!definition || problem || stale || !diff.length || !review) return;
		const result = await action.run((ctx) => edit.revise({ base: base.revision, definition }, ctx));
		if (result.kind !== "done") return;
		setAnswer(result.value);
		if (result.value.applied) {
			load(result.value);
			setSaved(result.value.revision);
		}
	};
	const patch = (change: Partial<Draft>) => {
		setSaved(undefined);
		setDraft((previous) => ({ ...previous, ...change }));
	};
	const plan = definition?.binding && !problem ? preview({ definition }) : undefined;
	return (
		<Stack gap="medium">
			<RowHeading>{t("revision", base.revision)}</RowHeading>
			<RowNote>{t("changes")}</RowNote>
			{saved !== undefined && <div role="status">{t("saved", saved)}</div>}
			{stale && !action.pending && (
				<>
					<div role="alert">{t("conflict", base.revision, latest.revision)}</div>
					<Action label={t("reload")} onClick={() => load(latest)}>
						<RefreshIcon />
					</Action>
				</>
			)}
			{!review && (
				<>
					<Scope draft={draft} patch={patch} />
					<RowHeading>{t("panels")}</RowHeading>
					{draft.panels.map((panel, i) => (
						<PanelEditor
							key={panel.id}
							panel={panel}
							groups={draft.groups}
							index={i}
							count={draft.panels.length}
							change={(change) => patch(changePanel(draft, panel.id, change))}
						/>
					))}
				</>
			)}
			{problem !== undefined ? (
				<ErrorLine
					text={checkValue(Key, draft.service) || checkValue(Key, draft.region) ? t("keys") : t("invalid")}
				/>
			) : !diff.length ? (
				<RowNote>{t("unchanged")}</RowNote>
			) : (
				(review || stale) && (
					<>
						{plan && <Text>{t("cost", plan.panels, plan.calls, plan.maxBytes)}</Text>}
						<RowHeading>{t("preview")}</RowHeading>
						{diff.map((row) => (
							<div className={styles.diff} key={row.key}>
								<strong>
									{row.key === "binding"
										? t("source")
										: row.key === "scope" || row.key === "links"
											? t(row.key)
											: row.key}
								</strong>
								<div>
									<b>{t("currentDefinition")}</b> <Summary item={row.current} />
								</div>
								<div>
									<b>{t("draft")}</b> <Summary item={row.draft} />
								</div>
							</div>
						))}
					</>
				)
			)}
			<ErrorLine text={action.error} />
			<div className={styles.tools}>
				{review && (
					<Button disabled={action.pending} onClick={() => setReview(false)}>
						{t("back")}
					</Button>
				)}
				{!stale &&
					(review ? (
						<Button hierarchy="primary" disabled={!diff.length} pending={action.pending} onClick={save}>
							{t("save")}
						</Button>
					) : (
						<Button hierarchy="primary" disabled={!diff.length} onClick={() => setReview(true)}>
							{t("preview")}
						</Button>
					))}
			</div>
		</Stack>
	);
}

function Scope({ draft, patch }: { draft: Draft; patch: (change: Partial<Draft>) => void }) {
	const { t } = useMessages(authorMessages);
	const fixed = draft.template === "checkout.v1";
	return (
		<>
			<RowHeading>{t("scope")}</RowHeading>
			<RowList>
				{draft.template && (
					<PickRow
						label={t("source")}
						options={(["checkout.v1", "signals.v1"] as const).map((value) => ({
							label: sourceLabel(bindingFor(value, draft.streams)),
							value,
						}))}
						value={draft.template}
						onPick={(template) => patch({ template })}
					/>
				)}
				<InputRow label={t("service")} value={draft.service} onChange={(service) => patch({ service })} />
				<InputRow label={t("region")} value={draft.region} onChange={(region) => patch({ region })} />
				<InputRow label={t("from")} value={draft.from} onChange={(from) => patch({ from })} />
				{!fixed && (
					<>
						<InputRow label={t("to")} value={draft.to} onChange={(to) => patch({ to })} />
						<InputRow label={t("step")} value={draft.step} onChange={(step) => patch({ step })} />
					</>
				)}
			</RowList>
			{draft.template && <RowNote>{t(fixed ? "fixed" : "flex")}</RowNote>}
		</>
	);
}

function PanelEditor({
	panel,
	groups,
	index,
	count,
	change,
}: {
	panel: Panel;
	groups: Draft["groups"];
	index: number;
	count: number;
	change: (action: Parameters<typeof changePanel>[2]) => void;
}) {
	const { t } = useMessages(authorMessages);
	return (
		<details className={styles.panel}>
			<summary>
				{index + 1}. {panel.title} · {t(panel.kind)}
			</summary>
			<RowList>
				<InputRow label={t("title")} value={panel.title} onChange={(title) => change((p) => ({ ...p, title }))} />
				{groups && (
					<PickRow
						label={t("panelGroup")}
						value={panel.group ?? ""}
						options={[
							{ value: "", label: t("ungrouped") },
							...groups.map(({ title, id }) => ({ value: id, label: `${title} · ${id}` })),
						]}
						onPick={(group) => change((p) => panelField(p, "group", group))}
					/>
				)}
				<PickRow
					label={t("width")}
					value={panel.width ?? "full"}
					options={[
						{ value: "full", label: t("full") },
						{ value: "half", label: t("half") },
					]}
					onPick={(width) => change((p) => ({ ...p, width }))}
				/>
				<SwitchRow
					label={t("collapse")}
					checked={!!panel.collapsed}
					onChange={(collapsed) => change((p) => ({ ...p, collapsed }))}
				/>
				{panel.kind === "plot" && (
					<PickRow
						label={t("display")}
						value={panel.display ?? "line"}
						options={(["line", "points", "value"] as const).map((value) => ({ value, label: t(value) }))}
						onPick={(display) => change((p) => (p.kind === "plot" ? { ...p, display } : p))}
					/>
				)}
				<ValueRow label={panel.id} value={panel.input} />
			</RowList>
			<label>
				{t("description")}
				<TextArea
					rows={3}
					maxLength={400}
					value={panel.description ?? ""}
					onChange={({ target: { value } }) => change((p) => panelField(p, "description", value))}
				/>
			</label>
			<div className={styles.tools}>
				{panel.description !== undefined && (
					<Button hierarchy="tertiary" onClick={() => change((p) => panelField(p, "description", ""))}>
						{t("clearDescription")}
					</Button>
				)}
				<Action label={t("up")} disabled={index === 0} onClick={() => change("up")}>
					<ArrowUpwardIcon />
				</Action>
				<Action label={t("down")} disabled={index === count - 1} onClick={() => change("down")}>
					<ArrowDownwardIcon />
				</Action>
				<Action label={t("duplicate")} disabled={count >= 60} onClick={() => change("duplicate")}>
					<LayersIcon />
				</Action>
				<Action label={t("remove")} disabled={count === 1} onClick={() => change("remove")}>
					<DeleteIcon />
				</Action>
			</div>
		</details>
	);
}

/** The review and the promotion preview show the same panel details. */
export function Summary({ item }: { item: Part | undefined }) {
	const { t } = useMessages(authorMessages);
	if (!item || typeof item === "string") return item || "—";
	if ("group" in item) {
		const { title, layout, parent } = item.group;
		return [`${item.index + 1}. ${title}`, t(layout), parent && t("parent", parent)].filter(Boolean).join(" · ");
	}
	if ("transform" in item) {
		const { label, operation, left, right } = item.transform;
		return `${item.index + 1}. ${label} · ${left} ${{ difference: "−", sum: "+", ratio: "÷" }[operation]} ${right}`;
	}
	const { panel, index } = item;
	const parts = [
		`${index + 1}. ${panel.title}`,
		panel.group && t("group", panel.group),
		t(panel.kind),
		t(panel.width ?? "full"),
		panel.collapsed ? t("collapse") : undefined,
	];
	if (panel.kind === "plot") {
		parts.push(t(panel.display ?? "line"), panel.series?.join(", "));
		if (panel.threshold) parts.push(`${t("threshold")}: ${panel.threshold.value} ${panel.threshold.unit}`);
	}
	return (
		<>
			{parts.filter(Boolean).join(" · ")}
			{panel.description && <div style={{ whiteSpace: "pre-wrap" }}>{panel.description}</div>}
		</>
	);
}
