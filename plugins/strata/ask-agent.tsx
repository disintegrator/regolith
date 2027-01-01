// Only the signed-in page can submit to a conversation. Nothing in this view runs an agent on a render, a
// comment, a receipt or a new reply. Choosing a session makes no grant and never changes the board's audience.
import { Button, Stack, Text } from "@earendil-works/elanor-react";
import { idOf, PI_WORKSPACE, type SessionId, sessionOf, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Mentions } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	CheckRow,
	ErrorLine,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SheetFrame,
	SwitchRow,
	useAction,
	useHeld,
	useMessages,
	usePeople,
	useRolePlaces,
	useSheet,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { useLayoutEffect, useRef, useState } from "react";
import { askMessages } from "./ask-messages.ts";
import type { Scene } from "./board-view.tsx";
import styles from "./board.module.css";
import { askInstruction, evidenceMention, questionLabel, selectionSummary } from "./mention.ts";
import type { Anchor, Thread } from "./model.ts";

type Draft = { text: string; request: string; clear: () => void };
type Props = { scene: Scene; anchor: Anchor; thread?: Thread; draft?: Draft };
type Target = { text: string; thread: string; comment: string } | { text: string; draft: Draft };
type Preview = Pick<Props, "scene" | "anchor"> & { target: Target; session: SessionId; path: string };

/** Pin the exact draft or follow-up shown when opening the sheet, not whichever comment is newest at delivery. */
export function AskAgent({ scene, anchor, thread, draft }: Props) {
	const { t } = useMessages(askMessages);
	const sheet = useSheet();
	const [target, setTarget] = useState<Target>();
	const [sent, setSent] = useState(false);
	if (!scene.meta || !scene.held.can.askAgent || !scene.held.can.discuss || thread?.resolved) return null;
	const latest = thread?.comments.at(-1);
	const open = () => {
		if (thread && latest) setTarget({ thread: thread.id, comment: latest.id, text: latest.text });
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
							<Button onClick={sheet.close}>{t("close")}</Button>
						</Stack>
					) : (
						<Destination
							scene={scene}
							anchor={anchor}
							target={target}
							done={() => {
								setSent(true);
								if ("draft" in target) target.draft.clear();
							}}
						/>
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

const NONE = [] as const;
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
	const feed = useHeld(AgentConversation, { session, conversation }, NONE);
	const mentions = useHeld(Mentions, { session, conversation }, NONE);
	const sender = feed.kind === "ready" ? feed.held.can.send : undefined;
	const checker = mentions.kind === "ready" ? mentions.held.can.send : undefined;
	const { discuss, askAgent } = scene.held.can;
	const action = useAction(sender);
	const [confirmed, setConfirmed] = useState(false);
	const [denied, setDenied] = useState(false);
	const [request] = useState(() => crypto.randomUUID());
	// A change of conversation or audience invalidates the confirmation before another step can send.
	const controller = useRef<AbortController>(undefined);
	useLayoutEffect(() => () => controller.current?.abort(), [sender, checker, discuss, askAgent]);
	if (feed.kind === "loading" || mentions.kind === "loading") return <Text>{t("loading")}</Text>;
	if (!sender || !checker || !askAgent || !discuss) return <ErrorLine text={t("unavailable")} />;
	const send = async () => {
		if (!confirmed || action.pending || controller.current) return;
		const { signal } = (controller.current = new AbortController());
		setDenied(false);
		const result = await action.run(async (context) => {
			const ctx = withAbortSignal(signal, context);
			const capture = scene.capture.id;
			const point = { workspace: scene.workspace, board: scene.thing, capture, anchor: anchor.id };
			// The session's worker checks access as its agents, not the person at this page. The server separately
			// checks Discuss there and the person's Send before issuing a question ID. Never send a text fallback.
			const check = async ({ type, subject }: ReturnType<typeof evidenceMention>) =>
				(await checker.check({ mentions: [{ type, subject }] }, ctx))[0] === "readable";
			if (!(await check(evidenceMention(point)))) return false;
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
			const { id: question } = await askAgent.ask({ capture, thread, session, request, refresh, comment }, ctx);
			const chip = evidenceMention({ ...point, thread, comment, question });
			if (!(await check(chip))) return false;
			signal.throwIfAborted();
			await sender.submit(
				{ parts: [askInstruction(refresh), chip], requestId: question, whenBusy: "followUp", to: "agent" },
				ctx,
			);
			return true;
		});
		controller.current = undefined;
		if (signal.aborted || result.kind !== "done") return;
		if (result.value) done();
		else setDenied(true);
	};
	return (
		<>
			<RowList>
				<CheckRow label={t("confirm")} checked={confirmed} onChange={setConfirmed} disabled={action.pending} />
			</RowList>
			<Button
				hierarchy="primary"
				data-strata-confirm-ask=""
				disabled={!confirmed}
				pending={action.pending}
				onClick={send}
			>
				{t(action.error || denied ? "retry" : "send")}
			</Button>
			{action.pending && <span role="status">{t("pending")}</span>}
			{action.error && <RowNote>{t("failed")}</RowNote>}
			<ErrorLine text={denied ? t("denied") : action.error} />
		</>
	);
}
