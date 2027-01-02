import { Button } from "@earendil-works/elanor-react";
import { sessionOf, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { PickRow, RowList, SheetFrame, useAction, useMessages, useSheet } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useRef, useState } from "react";
import type { DashboardProposal, DashboardTool } from "./contract.ts";
import { DashboardEditor, emptyRecipe } from "./dashboard-editor.tsx";
import { dashboardEditorMessages } from "./dashboard-editor-messages.ts";
import { dashboardMessages } from "./dashboard-messages.ts";
import { useProposalGuard } from "./dashboard-proposal.ts";
import { type Destination, type Example, example, type NamedSource, ReviewDashboard } from "./dashboard-review.tsx";
import type { DashboardAccess, DashboardOptions } from "./dashboard-view.tsx";
import styles from "./dashboard.module.css";
import {
	type DashboardBinding,
	type DashboardPresentation,
	type DashboardSourceHint,
	validBinding,
	validPresentation,
	validRecipe,
} from "./source/dashboard-recipe.ts";

type Server = { id: string; name: string };
type Registration = {
	presentation?: DashboardPresentation;
	binding: DashboardBinding;
	sources: NamedSource[];
	expanded: Example;
};

// A changed server clears the tool immediately. A late tool list belongs only to the selection that requested it.
function Connect({
	alias,
	hint,
	access,
	servers: available,
	restored,
	options,
	choose,
}: {
	alias: string;
	hint?: DashboardSourceHint;
	access: DashboardAccess;
	servers: Server[];
	restored?: NamedSource;
	options?: DashboardTool[];
	choose: (source?: NamedSource) => void;
}) {
	const { t } = useMessages(dashboardMessages);
	const editor = useMessages(dashboardEditorMessages);
	const servers = hint ? available.filter((s) => s.name === hint.server) : available;
	const [server, select] = useState<Server | undefined>(() => servers.find((s) => s.id === restored?.source));
	const [candidates, list] = useState<DashboardTool[] | null | undefined>(options);
	const tools = hint && candidates ? candidates.filter((t) => t.name === hint.tool) : candidates;
	const [tool, pick] = useState<DashboardTool | undefined>(() => tools?.find((tool) => tool.name === restored?.tool));
	const { overlap } = useAction(access);
	const current = useRef<AbortController>(undefined);
	useLayoutEffect(() => () => current.current?.abort(), []);
	const discover = async (id: string) => {
		const next = servers.find((s) => s.id === id);
		if (!next) return;
		current.current?.abort();
		const request = new AbortController();
		current.current = request;
		select(next);
		pick(undefined);
		list(undefined);
		choose();
		const reply = await overlap((ctx) => access.dashboardTools({ source: id }, withAbortSignal(request.signal, ctx)));
		if (!request.signal.aborted) list(reply.kind === "done" ? reply.value : null);
	};
	return (
		<section className={styles.source} aria-label={alias}>
			<strong>
				<code dir="ltr">{alias}</code>
			</strong>
			{!servers.length ? (
				<p role="status">{editor.t("noMatch")}</p>
			) : (
				<RowList>
					<PickRow
						label={t("server")}
						data={{ "data-strata-dashboard-server": alias }}
						options={servers.map((s) => ({ value: s.id, label: s.name ? `${s.name} · ${s.id}` : s.id }))}
						value={server?.id ?? ""}
						placeholder={t("chooseServer")}
						onPick={discover}
					/>
					{server && tools && tools.length > 0 && (
						<PickRow
							label={t("tool")}
							data={{ "data-strata-dashboard-tool": alias }}
							options={tools.map((item) => ({ value: item.name, label: item.name }))}
							value={tool?.name ?? ""}
							placeholder={t("chooseTool")}
							onPick={(name) => {
								const next = tools.find((item) => item.name === name);
								pick(next);
								choose(
									next && {
										alias,
										source: server.id,
										name: server.name,
										tool: next.name,
										fingerprint: next.fingerprint,
									},
								);
							}}
						/>
					)}
				</RowList>
			)}
			{server && !tools?.length && (
				<p className={styles.hint} role="status">
					{hint && tools
						? editor.t("noMatch")
						: t(tools === null ? "unknownSources" : tools ? "noTools" : "fetching")}
				</p>
			)}
			{tool && (
				<details>
					<summary>{t("hints")}</summary>
					<pre dir="ltr">{tool.inputSchema}</pre>
				</details>
			)}
		</section>
	);
}

export function DashboardControls({
	access,
	board,
	base,
	saved,
	presentation: initial,
	proposal,
	onStale,
	onDismiss,
	place,
	online,
	clock,
	onSave,
	cancel,
}: {
	access: DashboardAccess;
	board: DashboardOptions["board"];
	base: number;
	saved?: DashboardBinding;
	presentation?: DashboardPresentation;
	proposal?: DashboardProposal;
	onStale: () => void;
	onDismiss: () => void;
	place: Destination;
	online: boolean;
	clock: NonNullable<DashboardOptions["clock"]>;
	onSave: (binding: DashboardBinding, presentation?: DashboardPresentation) => void;
	cancel: () => void;
}) {
	const { t } = useMessages(dashboardMessages);
	const editor = useMessages(dashboardEditorMessages);
	const [presentation, setPresentation] = useState(initial);
	const hints = presentation?.sourceHints ?? [];
	const [recipe, change] = useState(() => proposal?.recipe ?? saved?.recipe ?? emptyRecipe());
	const [staging, stage] = useState(false);
	const [servers, list] = useState<Server[] | null>();
	const [selected, bind] = useState<NamedSource[]>([]);
	const [restored, setRestored] = useState<Map<string, DashboardTool[]>>();
	const [imported, markImported] = useState(false);
	const [listingVersion, relist] = useState(0);
	const current = useRef<AbortController>(undefined);
	useLayoutEffect(() => () => current.current?.abort(), []);
	const [review, setReview] = useState<Registration>();
	const [invalid, fail] = useState(false);
	const [error, setError] = useState(false);
	const listing = useAction(access);
	const saving = useAction(access);
	const dismissing = useAction(access);
	const pending = dismissing.pending || saving.pending;
	const sheet = useSheet();
	useProposalGuard(access, proposal, online, pending, () => {
		if (sheet.isOpen("register")) sheet.close();
		onStale();
	});
	const dismiss = async () => {
		const remove = access.dismissDashboardProposal;
		if (!proposal || !remove) return;
		const answer = await dismissing.run((ctx) => remove({ id: proposal.id }, ctx));
		if (answer.kind === "done") onDismiss();
	};
	const aliases = Array.from(new Set(recipe.panels.map((p) => p.source)));
	const sources = aliases.flatMap((alias) => selected.filter((s) => s.alias === alias));
	const binding: DashboardBinding = {
		session: sessionOf(board.workspace),
		recipe,
		bindings: sources.map(({ alias, source, tool, fingerprint }) => ({ alias, source, tool, fingerprint })),
	};
	const valid =
		validBinding(binding) &&
		(!presentation || validPresentation(recipe, presentation)) &&
		hints.every((h) => sources.some((s) => s.alias === h.alias && s.name === h.server && s.tool === h.tool));
	const reset = () => {
		current.current?.abort();
		relist((n) => n + 1);
		bind([]);
		list(undefined);
		setRestored(undefined);
	};
	const find = async (reuse: boolean) => {
		reset();
		const controller = new AbortController();
		current.current = controller;
		const { signal } = controller;
		const reply = await listing.run(async (ctx) => {
			const request = withAbortSignal(signal, ctx);
			const rows = await access.dashboardSources({}, request);
			const choices: NamedSource[] = [];
			const tools = new Map<string, DashboardTool[]>();
			if (reuse && saved && !imported) {
				// Restoring a choice is not restoring consent. Only exact, currently listed versions qualify.
				for (const previous of saved.bindings) {
					const server = rows.find((s) => s.id === previous.source);
					if (!server || !aliases.includes(previous.alias) || signal.aborted) continue;
					const hint = hints.find((h) => h.alias === previous.alias);
					if (
						hint &&
						(previous.tool !== hint.tool ||
							server.name !== hint.server ||
							rows.filter((r) => r.name === hint.server).length !== 1)
					)
						continue;
					const available = tools.get(server.id) ?? (await access.dashboardTools({ source: server.id }, request));
					tools.set(server.id, available);
					if (available.some((t) => t.name === previous.tool && t.fingerprint === previous.fingerprint))
						choices.push({ ...previous, name: server.name });
				}
			}
			return { rows, tools, choices };
		});
		if (signal.aborted || reply.kind === "busy") return;
		if (reply.kind === "failed" || !reply.value) return list(null);
		list(reply.value.rows);
		bind(reply.value.choices);
		if (reuse) setRestored(reply.value.tools);
	};
	const register = () => {
		if (!valid || staging || !online) return;
		const expanded = example(binding, clock.now());
		if (!expanded) return fail(true);
		setReview({ binding, sources, expanded, presentation });
		setError(false);
		sheet.open("register", { ended: () => setReview(undefined) });
	};
	const save = async () => {
		if (!review || !online) return;
		if (proposal && proposal.expiresAt <= clock.now()) return onStale();
		const input = { base, binding: review.binding, trustReadOnly: true };
		// An explicit empty presentation replaces a prior mapping. Never fall back to a lossy legacy write.
		const metadata = review.presentation;
		const reply = await saving.run((ctx) => {
			if (proposal) {
				const request = { ...input, id: proposal.id };
				if (metadata && access.registerDashboardProposalWithViews)
					return access.registerDashboardProposalWithViews({ ...request, presentation: metadata }, ctx);
				if (!metadata && access.registerDashboardProposal) return access.registerDashboardProposal(request, ctx);
			} else {
				if (metadata && access.saveDashboardWithViews)
					return access.saveDashboardWithViews({ ...input, presentation: metadata }, ctx);
				if (!metadata) return access.saveDashboard(input, ctx);
			}
			throw new Error(t("saveError"));
		});
		if (reply.kind === "done") {
			sheet.close();
			onSave(review.binding, review.presentation);
		} else if (reply.kind === "failed") setError(true);
	};
	const revise = (next: typeof recipe) => {
		if (proposal) reset();
		else bind((items) => items.filter((item) => next.panels.some((p) => p.source === item.alias)));
		change(next);
		fail(false);
	};
	const choose = (alias: string, choice?: NamedSource) => {
		fail(false);
		bind((items) => [...items.filter((item) => item.alias !== alias), ...(choice ? [choice] : [])]);
	};

	const findButton = (
		<Button hierarchy="secondary" disabled={!online || listing.pending || staging} onClick={() => find(false)}>
			{t("find")}
		</Button>
	);
	return (
		<>
			{saving.pending && <p role="status">{t("saving")}</p>}
			{error && !review && <p role="alert">{t("saveError")}</p>}
			{dismissing.error && <p role="alert">{t("dismissError")}</p>}
			<div className={styles.editor} inert={pending}>
				{proposal && (
					<div className={styles.actions}>
						<Button hierarchy="tertiary" disabled={!online || pending} onClick={dismiss}>
							{t("dismissProposal")}
						</Button>
					</div>
				)}
				<DashboardEditor
					recipe={recipe}
					presentation={presentation}
					onChange={revise}
					onStaging={stage}
					onImport={(next) => {
						setPresentation(next ?? (initial ? {} : undefined));
						reset();
						markImported(true);
					}}
				/>
				<section className={styles.setup}>
					<div className={styles.toolbar}>
						<h3>{t("setup")}</h3>
						<div className={styles.actions}>
							{saved && !imported && (
								<Button hierarchy="secondary" disabled={!online || listing.pending} onClick={() => find(true)}>
									{t("reuse")}
								</Button>
							)}
							{findButton}
						</div>
					</div>
					<p className={styles.hint}>{t("sourceHelp")}</p>
					{hints.map((h) => (
						<p key={h.alias} className={styles.hint}>
							<code>{h.alias}</code> · {editor.t("requiredSource", h.server, h.tool)}
						</p>
					))}
					{listing.pending && <p role="status">{t("checking")}</p>}
					{servers === null && <p role="alert">{t("unknownSources")}</p>}
					{servers?.length === 0 && <p role="status">{t("empty")}</p>}
					{servers && servers.length > 0 && (
						<div className={styles.sources} key={listingVersion}>
							{aliases.map((alias) => {
								const picked = selected.find((item) => item.alias === alias);
								return (
									<Connect
										key={alias}
										{...{ alias, servers, access }}
										hint={hints.find((h) => h.alias === alias)}
										restored={picked}
										options={restored?.get(picked?.source ?? "")}
										choose={(choice) => choose(alias, choice)}
									/>
								);
							})}
						</div>
					)}
					{restored && sources.length < aliases.length && <p role="status">{t("changed")}</p>}
					{(!valid || invalid) && (
						<p className={styles.hint}>{t(invalid || !validRecipe(recipe) ? "invalid" : "missing")}</p>
					)}
				</section>
				<div className={styles.actions}>
					{saved && (
						<Button hierarchy="tertiary" onClick={cancel} disabled={saving.pending}>
							{t("discardEdit")}
						</Button>
					)}
					<Button
						hierarchy="primary"
						disabled={!valid || staging || !online || pending}
						aria-haspopup="dialog"
						onClick={register}
					>
						{t("register")}
					</Button>
				</div>
			</div>
			{review && sheet.isOpen("register") && (
				<SheetFrame title={t("registering")} onClose={sheet.close}>
					<ReviewDashboard
						place={place}
						proposal={!!proposal}
						{...review}
						confirm={save}
						cancel={sheet.close}
						error={error}
						saving={saving.pending}
					/>
				</SheetFrame>
			)}
		</>
	);
}
