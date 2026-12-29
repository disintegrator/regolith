// One message: who wrote it, what they said and when; at the top level also the way into its thread.
import { Button, IconButton, Message as Elanor } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ReplyIcon, SmartToyIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { PersonInitial } from "@earendil-works/pi-roam/v1/web/chrome";
import { type MessageSender, SenderLine } from "@earendil-works/pi-roam/v1/web/transcript";
import * as Predicate from "effect/Predicate";
import { memo, type ReactNode, useMemo } from "react";
import { Answer, Post } from "./answer.tsx";
import styles from "./channel.module.css";
import type { Author, Message, RunCard as Run, TopMessage } from "./contract.ts";
import { useMessageTime } from "./message-time.ts";
import { messages } from "./messages.ts";
import { NoticeRow } from "./notice.tsx";
import { type Retry, RunCard } from "./run-card.tsx";
import { Said } from "./said.tsx";

/** A message's key in its list. */
export function keyOf({ n }: Pick<Message, "n">): string {
	return `m${n}`;
}

/** The number of the message a key names. */
export function numberOf(key: string): number {
	return Number(key.slice(1));
}

/** The name a message goes by. */
export function nameOf(author: Author, agent: string, plugin: string): string {
	switch (author.kind) {
		case "person":
			return author.name;
		case "agent":
			return author.handle === "" ? agent : author.handle;
		case "plugin":
			return plugin;
	}
}

export const MessageRow = memo(function MessageRow({
	message,
	workspace,
	shown,
	replies,
	onOpen,
	run,
	retry,
	offered,
	beside,
}: {
	readonly message: Message | TopMessage;
	readonly workspace: WorkspaceId;
	/** The address names this message. */
	readonly shown: boolean;
	/** How many replies its thread has; left out: it isn't said, and nothing opens the thread. */
	readonly replies?: number | undefined;
	readonly onOpen?: ((n: number) => void) | undefined;
	/** The work of the thread this message is the first of. */
	readonly run?: Run | undefined;
	readonly retry?: Retry | undefined;
	/** The buttons under it. */
	readonly offered?: ReactNode;
	/** It is shown beside the session of that work. */
	readonly beside?: boolean | undefined;
}) {
	const { t } = useMessages(messages);
	const { author, notice } = message;
	const time = useMessageTime()(message.at);
	const where = useMemo(() => ({ workspace }), [workspace]);
	const name = nameOf(author, t("theAgent"), t("thePlugin"));
	if (notice !== null) return <NoticeRow notice={notice} message={message} shown={shown} />;
	return (
		<div
			className={styles.message}
			data-audience={message.audience}
			data-message={message.n}
			data-shown={shown ? "" : undefined}
		>
			<span aria-hidden="true" className={styles.initial}>
				{author.kind === "agent" ? (
					<span className={styles.agent}>
						<SmartToyIcon />
					</span>
				) : (
					<PersonInitial name={name} size="medium" />
				)}
			</span>
			<Elanor.Root align="start" aria-roledescription={t("message")} className={styles.body} time={time.label}>
				<div className={styles.line}>
					<SenderLine sender={senderOf(author, name)} />
					<Elanor.Time className={styles.time} dateTime={time.dateTime} />
					{message.pressed ? <span className={styles.time}>{t("withButton")}</span> : null}
					{message.audience === "agents" ? <span className={styles.time}>{t("forAgents")}</span> : null}
					{replies === undefined || replies > 0 || onOpen === undefined ? null : (
						<IconButton
							aria-label={t("replyTo", name)}
							className={styles.reply}
							data-open-thread={message.n}
							density="compact"
							hierarchy="tertiary"
							onClick={() => onOpen(message.n)}
						>
							<ReplyIcon />
						</IconButton>
					)}
				</div>
				{message.kind === "answer" ? (
					<Answer message={message} />
				) : author.kind === "agent" && message.parts.every(Predicate.isString) ? (
					<Post message={message} session={author.session} />
				) : (
					<Said parts={message.parts} where={where} />
				)}
				{offered}
				{run === undefined ? null : <RunCard beside={beside} retry={retry} run={run} />}
				{replies === undefined || replies === 0 || onOpen === undefined ? null : (
					<Button
						aria-label={t("repliesTo", replies, name)}
						className={styles.replies}
						data-open-thread={message.n}
						density="compact"
						hierarchy="tertiary"
						iconStart={<ReplyIcon />}
						onClick={() => onOpen(message.n)}
					>
						{t("replies", replies)}
					</Button>
				)}
			</Elanor.Root>
		</div>
	);
});

function senderOf(author: Author, name: string): MessageSender {
	switch (author.kind) {
		case "person":
			return { kind: "person", name };
		case "agent":
			return { kind: "agent", title: name };
		case "plugin":
			return { kind: "plugin", name };
	}
}
