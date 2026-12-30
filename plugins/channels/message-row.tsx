// One message: who wrote it, what they said and when; at the top level also the way into its thread.
import { Button, IconButton, Message as Elanor } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ReplyIcon, useMe, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type MessageSender, SenderLine } from "@earendil-works/pi-roam/v1/web/transcript";
import * as Predicate from "effect/Predicate";
import { memo, type ReactNode, useMemo } from "react";
import { Answer, Post } from "./answer.tsx";
import styles from "./channel.module.css";
import type { Author, Message, RunCard as Run, TeamCard, TopMessage } from "./contract.ts";
import { useMessageTime } from "./message-time.ts";
import { messages } from "./messages.ts";
import { NoticeRow } from "./notice.tsx";
import { type Retry, RunCard } from "./run-card.tsx";
import { Said } from "./said.tsx";
import { type Steer, TeamPanel } from "./team-panel.tsx";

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
	joined,
	replies,
	onOpen,
	run,
	retry,
	team,
	steer,
	question,
	gap,
	offered,
	beside,
}: {
	readonly message: Message | TopMessage;
	readonly workspace: WorkspaceId;
	/** The address names this message. */
	readonly shown: boolean;
	/** The row before is the same writer's (`continues`), with no card or buttons between. */
	readonly joined?: boolean | undefined;
	/** How many replies its thread has; left out: it isn't said, and nothing opens the thread. */
	readonly replies?: number | undefined;
	readonly onOpen?: ((n: number) => void) | undefined;
	/** The work of the thread this message is the first of. */
	readonly run?: Run | undefined;
	readonly retry?: Retry | undefined;
	/** The team of the thread this message is the first of, and what may be done with it. */
	readonly team?: TeamCard | undefined;
	readonly steer?: Steer | undefined;
	/** The question it is, drawn in place of its words. */
	readonly question?: ReactNode;
	/** What an answer goes without, over its words. */
	readonly gap?: ReactNode;
	/** The buttons under it. */
	readonly offered?: ReactNode;
	/** It is shown beside the session of that work. */
	readonly beside?: boolean | undefined;
}) {
	const { t } = useMessages(messages);
	const me = useMe();
	const { author, notice } = message;
	const time = useMessageTime()(message.at);
	const where = useMemo(() => ({ workspace }), [workspace]);
	const name = nameOf(author, t("theAgent"), t("thePlugin"));
	if (notice !== null) return <NoticeRow notice={notice} message={message} shown={shown} />;
	const own = author.kind === "person" && me?.kind === "person" && author.person === me.person;
	const grouped =
		joined && !shown && run === undefined && team === undefined && offered === undefined && question === undefined;
	// A short follow-up can do without a second byline. An agent's Markdown can run to pages: keep its handle.
	const continuation = grouped && author.kind === "person";
	const sent = <Elanor.Time dateTime={time.dateTime} />;
	const reply =
		replies !== 0 || onOpen === undefined ? null : (
			<IconButton
				aria-label={t("replyTo", name)}
				className={styles.reply}
				data-open-thread={message.n}
				density="default"
				hierarchy="tertiary"
				onClick={() => onOpen(message.n)}
				title={t("replyTo", name)}
			>
				<ReplyIcon />
			</IconButton>
		);
	const heading = (
		<div className={styles.line}>
			<SenderLine sender={senderOf(author, name)} />
			{sent}
			{message.pressed ? <span>{t("withButton")}</span> : null}
			{message.audience === "agents" ? <span>{t("forAgents")}</span> : null}
			{author.kind === "person" ? null : reply}
		</div>
	);
	return (
		<Elanor.Root
			align={own ? "end" : "start"}
			aria-label={continuation ? name : undefined}
			aria-roledescription={t("message")}
			className={styles.message}
			data-audience={message.audience}
			data-joined={grouped ? "" : undefined}
			data-message={message.n}
			data-shown={shown ? "" : undefined}
			time={time.label}
		>
			{author.kind === "person" ? (
				<>
					<Elanor.Bubble>
						{continuation ? null : heading}
						<div className={styles.words}>
							<Said parts={message.parts} where={where} />
							{continuation ? sent : null}
						</div>
						{run === undefined ? null : <RunCard beside={beside} retry={retry} run={run} />}
						{team === undefined ? null : <TeamPanel card={team} onOpen={onOpen} steer={steer} />}
					</Elanor.Bubble>
					{reply === null ? null : <Elanor.Actions>{reply}</Elanor.Actions>}
				</>
			) : (
				<>
					{heading}
					{gap}
					{question !== undefined ? (
						question
					) : message.kind === "answer" ? (
						<Answer message={message} />
					) : author.kind === "agent" && message.parts.every(Predicate.isString) ? (
						<Post message={message} session={author.session} />
					) : (
						<Said parts={message.parts} where={where} />
					)}
					{offered}
				</>
			)}
			{replies === undefined || replies === 0 || onOpen === undefined ? null : (
				<Elanor.Footer>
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
				</Elanor.Footer>
			)}
		</Elanor.Root>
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
