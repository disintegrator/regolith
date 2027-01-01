import { Button, Stack, Text } from "@earendil-works/elanor-react";
import { mayMake, NAME_MAX, PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	type Action,
	CheckRow,
	ErrorLine,
	InputRow,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SheetFrame,
	SwitchRow,
	useAction,
	useLinks,
	useMakeIn,
	useMessages,
	useNames,
	usePeople,
	useRolePlaces,
	useSheet,
	useWorkspace,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { sourceLabel } from "./authoring.ts";
import { Summary } from "./author.tsx";
import { authorMessages } from "./author-messages.ts";
import styles from "./author.module.css";
import { BoardKind } from "./contract.ts";
import type { Definition } from "./model.ts";
import { preview, validateDefinition } from "./planner.ts";
import { templateOf } from "./promotion-template.ts";

const DESTINATIONS = { containers: true, makes: BoardKind } as const;
const MAKES = ["makes"] as const;

export function Promote({ definition, close }: { definition: Definition; close: () => void }) {
	const sheet = useSheet();
	const { t } = useMessages(authorMessages);
	return (
		<>
			<Button aria-haspopup="dialog" onClick={() => sheet.open("promote")}>
				{t("promote")}
			</Button>
			{sheet.isOpen("promote") && (
				<SheetFrame title={t("promote")} onClose={sheet.close}>
					<Destination definition={definition} close={close} />
				</SheetFrame>
			)}
		</>
	);
}

function Destination({ definition, close }: { definition: Definition; close: () => void }) {
	const { t } = useMessages(authorMessages);
	const names = useNames();
	const places = useRolePlaces(PI_WORKSPACE, DESTINATIONS);
	const action = useAction();
	const [workspace, setWorkspace] = useState<WorkspaceId>();
	if (places.kind === "failed") return <ErrorLine text={places.error} />;
	if (places.kind !== "ready") return <Text>{places.kind === "loading" ? t("loading") : t("unavailable")}</Text>;
	const options = places.rows
		.map((row) => ({
			value: row.workspace,
			label: [...row.path.slice(1, -1).map((place) => place.name), names.place(row.kind, row.name)].join(" › "),
		}))
		.sort((a, b) => a.label.localeCompare(b.label));
	if (!options.length) return <Text>{t("none")}</Text>;
	const selected = options.find((option) => option.value === workspace);
	return (
		<Stack gap="medium" inert={action.pending}>
			<RowList>
				<PickRow
					label={t("destination")}
					options={options}
					value={selected?.value ?? ""}
					placeholder={t("choose")}
					onPick={(id) => setWorkspace(options.find((option) => option.value === id)?.value)}
				/>
			</RowList>
			{selected && (
				<Preview
					key={selected.value}
					action={action}
					workspace={selected.value}
					path={selected.label}
					definition={definition}
					close={close}
				/>
			)}
		</Stack>
	);
}

function Preview({
	action,
	workspace,
	path,
	definition,
	close,
}: {
	action: Action;
	workspace: WorkspaceId;
	path: string;
	definition: Definition;
	close: () => void;
}) {
	const { t } = useMessages(authorMessages);
	const hold = useWorkspace(workspace, MAKES);
	const people = usePeople(workspace);
	const [captions, setCaptions] = useState(false);
	const [name, setName] = useState("");
	const template = templateOf(definition, (panel, i) => `${t(panel.kind)} ${i + 1}`, captions);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (people.kind === "failed") return <ErrorLine text={people.error} />;
	if (hold.kind === "loading" || people.kind === "loading") return <Text>{t("loading")}</Text>;
	if (!template || hold.kind !== "ready" || !mayMake(hold.held.data.makes, BoardKind) || people.kind !== "ready")
		return <Text>{t("unavailable")}</Text>;
	const audience = people.rows.map(({ partyKey, role }) => [partyKey, role]);
	const labels = people.rows.flatMap((row) => (row.unnamed || !row.name ? [] : [row.name]));
	return (
		<>
			<Text>{t("audience", path)}</Text>
			<details className={styles.panel}>
				<summary>{t("roles", audience.length)}</summary>
				{labels.join(", ")}
			</details>
			<RowList>
				<InputRow label={t("name")} value={name} onChange={setName} />
				<SwitchRow label={t("captions")} checked={captions} onChange={setCaptions} description={t("caution")} />
			</RowList>
			<RowHeading>{t("template")}</RowHeading>
			<RowNote>{t("copied")}</RowNote>
			<RowList>
				<ValueRow label={t("source")} value={template.binding && sourceLabel(template.binding)} />
				<ValueRow
					label={t("scope")}
					value={`${template.scope.service} · ${template.scope.region}`}
					description={`${new Date(template.scope.window.from).toISOString()} → ${new Date(template.scope.window.to).toISOString()} · ${template.scope.stepMs} ms`}
				/>
			</RowList>
			<div className={styles.diff}>
				{template.groups?.map((group, index) => (
					<div key={group.id}>
						<strong>{group.id}</strong> · <Summary item={{ group, index }} />
					</div>
				))}
				{template.transforms?.map((transform, index) => (
					<div key={transform.id}>
						<strong>{transform.id}</strong> · <Summary item={{ transform, index }} />
					</div>
				))}
				{template.panels.map((panel, index) => (
					<div key={panel.id}>
						<Summary item={{ panel, index }} />
					</div>
				))}
			</div>
			{validateDefinition(template) !== undefined ? (
				<ErrorLine text={t("invalid")} />
			) : (
				<Confirm
					key={JSON.stringify([path, name, template, audience])}
					action={action}
					template={template}
					name={name.trim()}
					workspace={workspace}
					close={close}
				/>
			)}
		</>
	);
}

/** Each confirmation belongs to exactly the audience, name and bytes shown. Don't navigate on a late answer. */
function Confirm({
	action,
	template,
	name,
	workspace,
	close,
}: {
	action: Action;
	template: Definition;
	name: string;
	workspace: WorkspaceId;
	close: () => void;
}) {
	const { t } = useMessages(authorMessages);
	const makeIn = useMakeIn();
	const links = useLinks();

	const [confirmed, setConfirmed] = useState(false);
	const shown = useRef(false);
	useEffect(() => {
		shown.current = true;
		return () => {
			shown.current = false;
		};
	}, []);
	const make = async () => {
		if (!confirmed || !name || name.length > NAME_MAX) return;
		const result = await action.run((ctx) => makeIn(workspace, BoardKind, { name, input: { template } }, ctx));
		if (result.kind !== "done" || !shown.current) return;
		links.open({ kind: "thing", workspace, thing: result.value.thing });
		close();
	};
	const plan = preview({ definition: template });
	return (
		<>
			<RowNote>{t("cost", plan.panels, plan.calls, plan.maxBytes)}</RowNote>
			<RowList>
				<CheckRow label={t("confirmText")} checked={confirmed} onChange={setConfirmed} disabled={action.pending} />
			</RowList>
			<Button
				hierarchy="primary"
				pending={action.pending}
				disabled={!name || name.length > NAME_MAX || !confirmed}
				onClick={make}
			>
				{t("confirm")}
			</Button>
			<ErrorLine text={name.length > NAME_MAX ? t("invalidName") : action.error} />
		</>
	);
}
