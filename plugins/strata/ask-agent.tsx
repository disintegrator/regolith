// Only the signed-in page can submit to a conversation. Nothing in this view runs an agent on a render, a
// comment, a receipt or a new reply. Choosing a session makes no grant and never changes the board's audience.
import { Button, Stack, Text } from "@earendil-works/elanor-react";
import {
	idOf,
	PI_WORKSPACE,
	type SessionId,
	sessionOf,
	str,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Mentions, type MentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	CloseIcon,
	CheckRow,
	ErrorLine,
	PickRow,
	plugin,
	RowHeading,
	RowList,
	RowNote,
	SheetFrame,
	slotOf,
	SwitchRow,
	useAction,
	useHost,
	useMessages,
	usePeople,
	useRolePlaces,
	useSheet,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Action } from "./action.tsx";
import { askMessages } from "./ask-messages.ts";
import type { Scene } from "./board-view.tsx";
import styles from "./board.module.css";
import { askInstruction, discussProbe, evidenceMention, questionLabel, selectionSummary } from "./mention.ts";
import { strataPlugin } from "./plugin.ts";
import type { Anchor, Thread } from "./model.ts";

type DraftRef = { request: string; clear: () => void };
type Draft = DraftRef & { text: string };
type Props = { scene: Scene; anchor: Anchor; thread?: Thread; draft?: Draft; currentDraft?: () => DraftRef };
type Target = { text: string; thread: string; comment: string; origin?: DraftRef } | { text: string; draft: Draft };
type Preview = Pick<Props, "scene" | "anchor"> & { target: Target; session: SessionId; path: string };

/** Pin the exact draft or follow-up shown when opening the sheet, not whichever comment is newest at delivery. */
export function AskAgent({ scene, anchor, thread, draft, currentDraft }: Props) {
	const { t } = useMessages(askMessages);
	const sheet = useSheet();
	const [target, setTarget] = useState<Target>();
	const [sent, setSent] = useState(false);
	if (!scene.meta || !scene.held.can.askAgent || !scene.held.can.discuss || thread?.resolved) return null;
	const latest = thread?.comments.at(-1);
	const open = () => {
		if (thread && latest)
			setTarget({ thread: thread.id, comment: latest.id, text: latest.text, origin: currentDraft?.() });
		else if (draft?.text.trim()) setTarget({ draft, text: draft.text });
		else return;
		setSent(false);
		sheet.open("ask");
	};
	return (
		<>
			<Button
				hierarchy="tertiary"
				aria-haspopup="dialog"
				data-strata-ask={thread?.id ?? ""}
				disabled={!latest && !draft?.text.trim()}
				onClick={open}
			>
				{t("ask")}
			</Button>
			{target && sheet.isOpen("ask") && (
				<SheetFrame title={t("ask")} onClose={sheet.close}>
					{sent ? (
						<Stack gap="medium">
							<p role="status">{t("sent")}</p>
							<Action label={t("close")} onClick={sheet.close}>
								<CloseIcon />
							</Action>
						</Stack>
					) : (
						<Destination scene={scene} anchor={anchor} target={target} done={() => setSent(true)} />
					)}
				</SheetFrame>
			)}
		</>
	);
}

type Done = { done: () => void };
const ALL = {};
function Destination(props: Omit<Preview, "session" | "path"> & Done) {
	const { t } = useMessages(askMessages);
	const places = useRolePlaces(PI_WORKSPACE, ALL);
	const [session, setSession] = useState<SessionId>();
	if (places.kind === "failed") return <ErrorLine text={places.error} />;
	if (places.kind !== "ready") return <Text>{t(places.kind === "loading" ? "loading" : "unavailable")}</Text>;
	const options = places.rows
		.filter((row) => row.kind === SessionWorkspace.name)
		.map((row) => ({
			value: sessionOf(row.workspace),
			label: [...row.path.slice(1, -1).map((p) => p.name), row.name || t("unnamed")].join(" › "),
		}))
		.sort((a, b) => a.label.localeCompare(b.label));
	if (!options.length) return <Text>{t("none")}</Text>;
	const selected = options.find((o) => o.value === session);
	return (
		<Stack gap="medium">
			<RowList>
				<PickRow
					label={t("destination")}
					data={{ "data-strata-ask-destination": "" }}
					options={options}
					value={selected?.value ?? ""}
					placeholder={t("choose")}
					onPick={(id) => setSession(options.find((o) => o.value === id)?.value)}
				/>
			</RowList>
			{selected && <Audience key={selected.value} {...props} session={selected.value} path={selected.label} />}
		</Stack>
	);
}

const MAIN = ["main"] as const;
function Audience(props: Preview & Done) {
	const { t } = useMessages(askMessages);
	const { session, path, scene, anchor, target } = props;
	const agent = useSessionAgent(session, MAIN);
	// Include overrides on the agent thing, not just workspace roles.
	const listed = useThings(session, { kind: AgentKind });
	const own = listed.kind === "ready" ? listed.rows.find((row) => row.from === null) : undefined;
	const people = usePeople(session, own ? { thing: idOf(AgentKind, own) } : undefined);
	const [refresh, setRefresh] = useState(false);
	if (agent.kind === "loading" || people.kind === "loading") return <Text>{t("loading")}</Text>;
	if (!own || agent.kind !== "ready" || !agent.held.can.send || !agent.held.data.main || people.kind !== "ready")
		return <ErrorLine text={t("unavailable")} />;
	const conversation = agent.held.data.main;
	const audience = people.rows.map(({ partyKey, role, name }) => [partyKey, role, name]);
	return (
		<>
			<RowHeading>{t("board")}</RowHeading>
			<p className={styles.words}>{target.text}</p>
			<RowNote>{t("boardInfo")}</RowNote>
			{!scene.capture.definition.binding && (
				<RowList>
					<SwitchRow label={t("refresh")} checked={refresh} onChange={setRefresh} description={t("refreshHelp")} />
				</RowList>
			)}
			<RowHeading>{t("transcript")}</RowHeading>
			<Text>{t("audience", path, session)}</Text>
			<RowNote>{t("roles", audience.length)}</RowNote>
			<Text>{people.rows.map((row) => row.name || t("unnamed")).join(", ")}</Text>
			<p className={styles.words}>
				{askInstruction(refresh)}@{questionLabel}
			</p>
			<RowNote>{selectionSummary(anchor.focus.selection)}</RowNote>
			<p className={styles.selection}>
				{[
					scene.thing,
					scene.capture.id,
					anchor.id,
					...("thread" in target ? [target.thread, target.comment] : []),
				].join(" · ")}
			</p>
			<RowNote>{t("preview")}</RowNote>
			<Confirm
				key={JSON.stringify([session, path, conversation, audience, refresh])}
				{...props}
				conversation={conversation}
				refresh={refresh}
			/>
		</>
	);
}

// Pi scopes stored slots to the signed-in person. Store only a UUID, never the question, conversation
// content or confirmation. Restoring a pending ID authorizes nothing, even for an identical recipient.
const requests = plugin(strataPlugin.name).pageSlot<string>("pending-ask", {
	initial: "",
	stored: {
		version: 1,
		schema: str({ pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$" }),
		evict: "last",
	},
});
function Confirm({
	scene,
	anchor,
	target,
	session,
	conversation,
	refresh,
	done,
}: Preview & Done & { conversation: ConversationKey; refresh: boolean }) {
	const { t } = useMessages(askMessages);
	const host = useHost();
	const { discuss, askAgent } = scene.held.can;
	const action = useAction(askAgent);
	const capture = scene.capture.id;
	const point = { workspace: scene.workspace, board: scene.thing, capture, anchor: anchor.id };
	const pending = (identity: string | [string, string]) =>
		slotOf(
			host,
			requests,
			JSON.stringify([scene.thing, capture, anchor.id, identity, session, conversation, refresh]),
		);
	const slot = pending("thread" in target ? [target.thread, target.comment] : target.draft.request);
	const ready = useSyncExternalStore(slot.subscribe, slot.ready);
	const pendingRequest = useSyncExternalStore(slot.subscribe, slot.read);
	const [storageFailed, setStorageFailed] = useState(false);
	const [confirmed, setConfirmed] = useState(false);
	const [denied, setDenied] = useState(false);
	// A change of conversation or audience invalidates the confirmation before another step can send.
	const controller = useRef<AbortController>(undefined);
	useLayoutEffect(() => () => controller.current?.abort(), [discuss, askAgent, slot]);
	if (!ready) return <Text>{t("loading")}</Text>;
	if (!askAgent || !discuss) return <ErrorLine text={t("unavailable")} />;
	const send = async () => {
		if (!confirmed || action.pending || controller.current || !slot.ready()) return;
		setDenied(false);
		const request = slot.read() || crypto.randomUUID();
		if (!slot.set(request)) {
			setStorageFailed(true);
			return;
		}
		setStorageFailed(false);
		const { signal } = (controller.current = new AbortController());
		const result = await action.run(async (context) => {
			const ctx = withAbortSignal(signal, context);
			// Even holding either object can start an idle session. Open only on this confirmed click; never on
			// selection, mounting a preview or restoring a pending request. The page acts as the signed-in person.
			const destination = { session, conversation };
			const mentions = await host.get(Mentions, destination, ctx);
			try {
				const checker = withTicks(mentions, "send");
				if (!checker) throw new Error(t("unavailable"));
				// The session's worker checks access as its agents, not the person at this page. The server separately
				// checks Discuss there and the person's Send before issuing a question ID. Never send a text fallback.
				const check = async ({ type, subject }: Pick<MentionPart, "type" | "subject">) =>
					(await checker.check({ mentions: [{ type, subject }] }, ctx))[0] === "readable";
				if (!(await check(discussProbe(point, session)))) return false;
				const feed = await host.get(AgentConversation, destination, ctx);
				try {
					const sender = withTicks(feed, "send");
					if (!sender) throw new Error(t("unavailable"));
					const thread =
						"thread" in target
							? target.thread
							: (
									await discuss.comment(
										{ capture, anchor: anchor.id, text: target.text, request: target.draft.request },
										ctx,
									)
								).id;
					// A reply may have arrived before ask (or before this retry). The draft always means the
					// original comment, not whichever message happens to be last now.
					const comment =
						"comment" in target
							? target.comment
							: (await discuss.review({ capture }, ctx))?.threads.find(
									(item) => item.id === thread && item.anchor === anchor.id,
								)?.comments[0]?.id;
					if (!comment) return false;
					// A new question can be retried from its saved draft OR from the comment it already posted.
					// Before registering the invitation, make both routes point to the same request. If a reply to
					// comment() was lost, the idempotent retry above recovers the original permanent identifiers.
					const posted = pending([thread, comment]);
					if (
						posted !== slot &&
						(!posted.ready() || (posted.read() && posted.read() !== request) || !posted.set(request))
					)
						return "storage";
					const { id: question } = await askAgent.ask(
						{ capture, thread, session, request, refresh, comment },
						ctx,
					);
					const chip = evidenceMention({ ...point, thread, comment, question });
					if (!(await check(chip))) return false;
					signal.throwIfAborted();
					await sender.submit(
						{ parts: [askInstruction(refresh), chip], requestId: question, whenBusy: "followUp", to: "agent" },
						ctx,
					);
					if (posted.read() === request) posted.remove();
					const draft = "draft" in target ? target.draft : target.origin;
					if (draft?.request) {
						const alias = pending(draft.request);
						if (alias.read() === request) {
							alias.remove();
							draft.clear();
						}
					}
					return true;
				} finally {
					feed.release();
				}
			} finally {
				mentions.release();
			}
		});
		controller.current = undefined;
		if (signal.aborted || result.kind !== "done") return;
		if (result.value === "storage") setStorageFailed(true);
		else if (result.value) done();
		else setDenied(true);
	};
	return (
		<>
			<RowList>
				<CheckRow
					data={{ "data-strata-ask-consent": "" }}
					label={t("confirm")}
					checked={confirmed}
					onChange={setConfirmed}
					disabled={action.pending}
				/>
			</RowList>
			<Button
				hierarchy="primary"
				data-strata-confirm-ask=""
				disabled={!confirmed || action.pending}
				pending={action.pending}
				onClick={send}
			>
				{t(pendingRequest ? "retry" : "send")}
			</Button>
			{action.pending && <span role="status">{t("pending")}</span>}
			{action.error && <RowNote>{t("failed")}</RowNote>}
			<ErrorLine text={storageFailed ? t("storage") : denied ? t("denied") : action.error} />
		</>
	);
}
