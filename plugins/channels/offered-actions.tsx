// The buttons an agent offered with its answer. A press sends a message in the person's own name, so it asks first, with
// every word that would go out. What the agent wrote is drawn as plain text throughout.
import { Button } from "@earendil-works/elanor-react";
import { type Context, type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { CheckIcon, ConfirmSheet, useMessages, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useId, useRef, useState } from "react";
import type { Action, RunCard } from "./contract.ts";
import { takesReplies } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./offered-actions.module.css";

/** Presses the button `action` of message `n`. */
export type Press = (n: number, action: string, ctx: Context) => Promise<unknown>;

export function OfferedActions({
	actions,
	run,
	workspace,
	press,
}: {
	/** Those of one message, in the order they were offered. */
	readonly actions: readonly Action[];
	/** The work of the thread. */
	readonly run: RunCard | undefined;
	/** Where the channel is seen from. */
	readonly workspace: WorkspaceId;
	/** Left out: the reader may not write here. */
	readonly press: Press | undefined;
}) {
	const { t } = useMessages(messages);
	const session = run?.session ?? null;
	if (press === undefined || run === undefined || session === null)
		return <Buttons {...{ actions, press }} may={NOBODY} own={run?.handle.name ?? ""} note={t("mayNotPress")} />;
	return <MayPress {...{ actions, workspace, press, run, session }} />;
}

type May = { readonly own: boolean | undefined; readonly other: boolean | undefined };
const NOBODY: May = { own: false, other: false };
const NOTHING = [] as const;
const MAKES = ["makes"] as const;

/** Asks what the reader may do: send to the thread's session, and make one for another handle. */
function MayPress({
	session,
	workspace,
	run,
	...rest
}: {
	readonly actions: readonly Action[];
	readonly run: RunCard;
	readonly session: SessionId;
	readonly workspace: WorkspaceId;
	readonly press: Press;
}) {
	const { t } = useMessages(messages);
	const takes = takesReplies(run);
	const agent = useSessionAgent(session, NOTHING);
	const place = useWorkspace(workspace, MAKES);
	const may: May = {
		own: agent.kind === "loading" ? undefined : takes && agent.kind === "ready" && agent.held.can.send !== undefined,
		other:
			place.kind === "loading"
				? undefined
				: place.kind === "ready" &&
					place.held.can.make !== undefined &&
					place.held.data.makes.includes(SessionWorkspace.name),
	};
	// Work that takes no more replies is nobody's want of a right.
	const note = t(takes || may.other === false ? "mayNotPress" : "takesNoMore");
	return <Buttons {...rest} may={may} note={note} own={run.handle.name} />;
}

function Buttons({
	actions,
	may,
	own,
	press,
	note,
}: {
	readonly actions: readonly Action[];
	readonly may: May;
	/** The name of the thread's own handle. */
	readonly own: string;
	readonly press: Press | undefined;
	/** Why some can't be pressed. */
	readonly note: string;
}) {
	const { t } = useMessages(messages);
	const mayPress = (action: Action) => (action.handle === null ? may.own : may.other);
	const barred = actions.some((action) => action.state === "open" && mayPress(action) === false);
	return (
		<div className={styles.offered}>
			<ul aria-label={t("offered")} className={styles.buttons}>
				{actions.map((action) => (
					<OfferedAction
						action={action}
						key={action.id}
						own={own}
						press={mayPress(action) === true ? press : undefined}
					/>
				))}
			</ul>
			{actions.some(({ state }) => state === "expired") ? <p className={styles.note}>{t("expired")}</p> : null}
			{barred ? <p className={styles.note}>{note}</p> : null}
		</div>
	);
}

function OfferedAction({
	action,
	own,
	press,
}: {
	readonly action: Action;
	readonly own: string;
	readonly press: Press | undefined;
}) {
	const { t } = useMessages(messages);
	const { n, id, label, text, handle, state, usedBy } = action;
	const note = useId();
	const item = useRef<HTMLLIElement>(null);
	// Its question goes only with its own end: a refusal must be read even if the button changed meanwhile.
	const [asked, setAsked] = useState(false);
	const pressed = useRef(false);
	useEffect(() => {
		// Used, the button can't keep the focus or take it back: what became of it does.
		const its = item.current;
		if (state === "open" || asked || !pressed.current || its === null) return;
		const { activeElement, body } = its.ownerDocument;
		if (activeElement === null || activeElement === body || its.contains(activeElement)) its.focus();
	}, [asked, state]);
	const button = (
		<Button
			className={styles.button}
			disabled={state !== "open" || press === undefined}
			hierarchy="secondary"
			onClick={() => setAsked(true)}
		>
			{label}
		</Button>
	);
	return (
		<li className={styles.item} data-action={id} data-action-state={state} ref={item} tabIndex={-1}>
			{button}
			{asked && press !== undefined ? (
				<ConfirmSheet
					act={t(handle === null ? "pressSend" : "pressStart")}
					danger={false}
					data={{ "data-action-question": id }}
					onClose={() => setAsked(false)}
					onConfirm={async (ctx) => {
						await press(n, id, ctx);
						pressed.current = true;
					}}
					text={<span id={note}>{t(handle === null ? "pressSendNote" : "pressStartNote")}</span>}
					title={handle === null ? t("pressSendTitle", own) : t("pressStartTitle", handle.name)}
				>
					{/* Every word a press sends, as it is: a long one scrolls. */}
					{/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keys scroll it. */}
					<div aria-labelledby={note} className={styles.words} data-action-words="" role="group" tabIndex={0}>
						{text}
					</div>
				</ConfirmSheet>
			) : null}
			{state === "used" ? (
				<span className={styles.became}>
					<CheckIcon aria-hidden />
					{t("pressedBy", usedBy?.name ?? "")}
				</span>
			) : null}
		</li>
	);
}
