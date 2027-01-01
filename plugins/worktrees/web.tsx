import { Button, Field, TextArea } from "@earendil-works/elanor-react";
import { defineFacet, uuidv7, mayMake, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ErrorLine,
	FolderIcon,
	InputRow,
	pageHold,
	plugin,
	RowList,
	RowNote,
	SheetFrame,
	useAction,
	useHeld,
	useMessages,
	usePageSlot,
	useSheet,
	useWatch,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions } from "@earendil-works/pi-roam/v1/web/coding";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useState } from "react";
import { randomBranch } from "./branch.ts";
import { BRANCH_MAX, SCRIPT_MAX, Script, Worktrees, type Settings } from "./contract.ts";
import { messages } from "./messages.ts";
import { worktreesPlugin } from "./plugin.ts";

// Import a v1 browser script only when no project defaults exist yet.
const saved = plugin(worktreesPlugin.name).pageSlot<string>("setup", {
	initial: "",
	stored: { version: 1, schema: Script, evict: "last" },
});
type Request = { workspace: WorkspaceId; show: (workspace: WorkspaceId) => void };
let ask: ((request: Request) => void) | undefined;
export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	pageHold(self, Launcher);
	self.contribute(CodingRailActions, [
		{
			id: worktreesPlugin.id("new"),
			title: messages.message("menu"),
			order: 21,
			icon: FolderIcon,
			appliesTo: (row) => row.kind === "workspace" && row.workspaceKind === Project.name,
			run: async (row, _ctx, links) => {
				// Let the phone's row menu close before putting another sheet on the stack.
				setTimeout(() =>
					ask?.({ workspace: row.workspace, show: (workspace) => links.open({ kind: "workspace", workspace }) }),
				);
			},
		},
	]);
});
function Launcher() {
	const { t } = useMessages(messages);
	const [request, setRequest] = useState<Request>();
	const { open, isOpen, close } = useSheet();
	useEffect(() => {
		ask = (request) => {
			setRequest(request);
			open("worktree");
		};
		return () => {
			ask = undefined;
		};
	}, [open]);
	return request && isOpen("worktree") ? (
		<SheetFrame title={t("title")} onClose={close}>
			<ProjectForm {...request} />
		</SheetFrame>
	) : null;
}
function ProjectForm(request: Request) {
	const nearest = useNearestDefaults(request.workspace);
	const { t } = useMessages(messages);
	if (nearest.kind === "loading") return null;
	if (nearest.kind === "failed") return <ErrorLine text={nearest.error} />;
	const location = nearest.defaults?.location;
	if (location?.kind !== "folder") return <RowNote>{t("unavailable")}</RowNote>;
	const { machine, folder } = location.location;
	return (
		<Form
			key={`${machine}:${folder}`}
			{...request}
			machine={machine}
			folder={folder}
			privateSession={nearest.defaults?.shared === false}
		/>
	);
}
const NONE = [] as const;
function Form({
	workspace,
	machine,
	folder,
	privateSession,
	show,
}: Request & { machine: MachineId; folder: string; privateSession: boolean }) {
	const { t } = useMessages(messages);
	const place = useWorkspace(workspace, NONE);
	const can = place.kind === "ready" ? place.held.can : undefined;
	const makes = useWatch(can?.present?.makes);
	const [draft] = useState(() => uuidv7());
	const held = useHeld(Worktrees, { workspace, machine, draft }, NONE);
	const [legacy, setLegacy] = usePageSlot(saved, workspace);
	const [settings, setSettings] = useState<Settings>();
	const [setup, setSetup] = useState<string>();
	const [teardown, setTeardown] = useState<string>();
	const [savedDefaults, setSavedDefaults] = useState(false);
	const remote = held.kind === "ready" ? held.held.plain : undefined;
	const reading = useAction();
	const { overlap } = reading;
	useEffect(() => {
		if (!remote) return;
		void overlap(async (ctx) => {
			setSettings(await remote.read({}, ctx));
		});
	}, [remote, overlap]);
	const [branch, setBranch] = useState(randomBranch);
	const [path, setPath] = useState<string>();
	const [ready, setReady] = useState(false);
	const action = useAction();
	const [starting, setStarting] = useState(false);
	if (place.kind === "loading" || held.kind === "loading") return null;
	if (held.kind === "failed") return <ErrorLine text={held.error} />;

	if (!can?.make || !makes || !mayMake(makes, SessionWorkspace) || !remote)
		return <RowNote>{t("unavailable")}</RowNote>;
	if (!settings) return <ErrorLine text={reading.error} />;
	const scripts = {
		setup: setup ?? settings.scripts?.setup ?? legacy,
		teardown: teardown ?? settings.scripts?.teardown ?? "",
	};
	const remember = () => {
		setSettings({ ...settings, scripts });
		setLegacy("");
		setSavedDefaults(true);
	};
	const name = branch.trim();
	const tooLong =
		name.length > BRANCH_MAX || scripts.setup.length > SCRIPT_MAX || scripts.teardown.length > SCRIPT_MAX;
	const start = () =>
		action.run(async (ctx) => {
			setStarting(true);
			try {
				const target = path ?? (await remote.create({ folder, branch: name }, ctx)).folder;
				setPath(target);
				if (!ready) {
					await remote.setup(scripts, ctx);
					remember();
					setReady(true);
				}
				show(await remote.start({ privateSession }, ctx));
			} finally {
				setStarting(false);
			}
		});
	return (
		<div style={{ display: "grid", gap: 12, overflowWrap: "anywhere" }}>
			<RowNote>
				{t("source")} <code>{folder}</code>
			</RowNote>
			{path ? (
				<>
					<strong>{name}</strong>
					<RowNote>
						{t("created")} <code>{path}</code>
					</RowNote>
				</>
			) : (
				<RowList>
					<InputRow
						label={t("branch")}
						autoFocus
						value={branch}
						onChange={(value) => {
							if (!action.pending) setBranch(value);
						}}
						placeholder="feat/example"
					/>
				</RowList>
			)}
			{!ready && (
				<>
					<Field.Root>
						<Field.Label>{t("setup")}</Field.Label>
						<TextArea
							data-worktree-setup=""
							rows={5}
							value={scripts.setup}
							disabled={action.pending}
							onValueChange={(value) => {
								setSetup(value);
								setSavedDefaults(false);
							}}
							placeholder={"mise trust\nwt hook -y pre-start"}
						/>
					</Field.Root>
					<Field.Root>
						<Field.Label>{t("teardown")}</Field.Label>
						<TextArea
							data-worktree-teardown=""
							rows={3}
							disabled={action.pending}
							value={scripts.teardown}
							onValueChange={(value) => {
								setTeardown(value);
								setSavedDefaults(false);
							}}
							placeholder="wt hook -y pre-remove"
						/>
					</Field.Root>
					<RowNote>{t("note")}</RowNote>
					<Button
						data-save-scripts=""
						hierarchy="secondary"
						disabled={tooLong || action.pending || savedDefaults}
						onClick={() =>
							void action.run(async (ctx) => {
								await remote.save(scripts, ctx);
								remember();
							})
						}
					>
						{t(savedDefaults ? "saved" : "save")}
					</Button>
				</>
			)}
			{settings.failed.map((item) => (
				<div key={item.session}>
					<RowNote>
						{t(item.tornDown ? "removeFailed" : "cleanupFailed")} <code>{item.folder}</code> ({item.branch})
					</RowNote>
					<Button
						data-retry-cleanup=""
						hierarchy="secondary"
						disabled={action.pending}
						onClick={() =>
							void action.run(async (ctx) => {
								await remote.retryCleanup({ session: item.session }, ctx);
								setSettings({
									...settings,
									failed: settings.failed.filter((other) => other.session !== item.session),
								});
							})
						}
					>
						{t("retryCleanup")}
					</Button>
				</div>
			))}
			<ErrorLine text={tooLong ? t("tooLong") : action.error} />
			{starting && <RowNote>{t(ready ? "opening" : path ? "running" : "adding")}</RowNote>}
			<Button
				data-start-worktree=""
				pending={starting}
				disabled={!name || tooLong || action.pending}
				onClick={() => void start()}
			>
				{t(ready ? "ready" : path ? "retry" : "start")}
			</Button>
		</div>
	);
}
