// One thread of a channel: its first message with its card, its replies and their buttons, and a composer. The channel's
// own view shows it, and the pane beside a session.
import { Marker, Notice } from "@earendil-works/elanor-react";
import { NotAvailable, useHeld, useMessages, useScreenId } from "@earendil-works/pi-roam/v1/web";
import { TranscriptColumn } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import styles from "./channel.module.css";
import { continues } from "./continues.ts";
import {
	type Action,
	type Message,
	type Question,
	type RunCard,
	type TeamCard,
	Thread,
	type TopMessage,
} from "./contract.ts";
import {
	type ChannelSeen,
	Conversation,
	Failed,
	Line,
	type More,
	type Rows,
	useRetry,
	useSteer,
	useVisible,
} from "./conversation.tsx";
import { useMarkSeen } from "./mark-seen.ts";
import type { MessageListHandle } from "./message-list.tsx";
import { keyOf, MessageRow } from "./message-row.tsx";
import { messages } from "./messages.ts";
import { OfferedActions, type Press } from "./offered-actions.tsx";
import type { Spot } from "./spot-route.ts";
import { useMissing } from "./team-panel.tsx";
import { type AnswerIt, TeamQuestion } from "./team-question.tsx";
import { readByThread, useReading } from "./unread.ts";

const THREAD_READ = ["first", "run", "replies", "actions", "team", "questions"] as const;

export type OpenThreadProps = ChannelSeen & {
	readonly spot: NonNullable<Spot>;
	/** A press began another thread: what comes of it for the reader. */
	readonly go: (spot: NonNullable<Spot>) => void;
	/** It stands beside its session: what is read there isn't seen in the channel, and its card leads nowhere. */
	readonly beside?: boolean | undefined;
	/** What stands over it. */
	readonly head: ReactNode;
};

export function OpenThread(props: OpenThreadProps) {
	const { workspace, thing, spot, head } = props;
	const { t } = useMessages(messages);
	const screen = useScreenId();
	const params = useMemo(
		() => ({ workspace, channel: thing, root: spot.root, screen }),
		[workspace, thing, spot.root, screen],
	);
	const thread = useHeld(Thread, params, THREAD_READ);
	let body: ReactNode;
	switch (thread.kind) {
		case "loading":
			body = <Line>{t("loading")}</Line>;
			break;
		case "unavailable":
			body = <NotAvailable />;
			break;
		case "failed":
			body = <Failed error={thread.error} />;
			break;
		case "ready": {
			const { first, run, replies, actions, team, questions } = thread.held.data;
			body =
				first === null ? (
					<Line>{t("threadGone")}</Line>
				) : (
					<ThreadMessages
						{...props}
						actions={actions.rows}
						first={first}
						run={run ?? undefined}
						more={thread.held.plain.more}
						questions={questions.rows}
						replies={replies}
						team={team ?? undefined}
						screen={screen}
					/>
				);
		}
	}
	return (
		<div className={styles.view} data-channel-view="thread">
			<header className={styles.head}>
				<TranscriptColumn>{head}</TranscriptColumn>
			</header>
			{body}
		</div>
	);
}

function ThreadMessages({
	held,
	workspace,
	thing,
	spot,
	first,
	run,
	team,
	questions,
	replies,
	actions,
	more,
	screen,
	go,
	beside,
}: OpenThreadProps & {
	readonly first: TopMessage;
	readonly run: RunCard | undefined;
	readonly team: TeamCard | undefined;
	readonly questions: readonly Question[];
	readonly replies: Rows<Message>;
	readonly actions: readonly Action[];
	readonly more: More;
	readonly screen: string;
}) {
	const { t } = useMessages(messages);
	const rows = useMemo(() => replies.rows.toReversed(), [replies.rows]);
	const [atEnd, setAtEnd] = useState(false);
	const visible = useVisible();
	const reading = useReading(thing);
	const seen =
		beside !== true && reading !== undefined && atEnd && visible
			? readByThread(reading, [first.n, ...rows.map(({ n }) => n)])
			: 0;
	const markError = useMarkSeen(workspace, thing, seen);
	const retry = useRetry(held);
	const steer = useSteer(held);
	const missing = useMissing();
	const questionOf = useMemo(() => new Map(questions.map((question) => [question.n, question])), [questions]);
	const offeredOn = useMemo(
		() =>
			Map.groupBy(
				actions.toSorted((a, b) => a.id.localeCompare(b.id)),
				({ n }) => n,
			),
		[actions],
	);
	const list = useRef<MessageListHandle>(null);
	const { write } = held.can;
	const press = useMemo<Press | undefined>(
		() =>
			write &&
			(async (n, action, ctx) => {
				const went = await write.press({ n, action }, ctx);
				// To where it went: the end of this thread, or the thread it began.
				if (went.root === spot.root) list.current?.toEnd();
				else if (ctx.abortSignal?.aborted !== true) go(went);
			}),
		[go, spot.root, write],
	);
	const answer = useMemo<AnswerIt | undefined>(
		() =>
			write &&
			(async ({ goal, id }, option, ctx) => {
				await write.answer({ root: spot.root, goal, question: id, option }, ctx);
				list.current?.toEnd();
			}),
		[spot.root, write],
	);
	const renderRow = useCallback(
		(message: Message, previous: Message | undefined) => {
			const offered = offeredOn.get(message.n);
			const question = questionOf.get(message.n);
			const isPartial = team?.outcome === "partial" && team.answerAt === message.n;
			return (
				<MessageRow
					joined={previous !== undefined && !offeredOn.has(previous.n) && continues(previous, message)}
					message={message}
					offered={
						offered && (
							<OfferedActions channel={thing} actions={offered} press={press} run={run} workspace={workspace} />
						)
					}
					gap={
						isPartial ? (
							<Notice.Root live={false} semantic="warning">
								<Notice.Icon />
								<Notice.Title data-team-gap="">{`${t("partialAnswer")} ${missing(team) || t("teamPartial")}`}</Notice.Title>
							</Notice.Root>
						) : undefined
					}
					question={question && <TeamQuestion answer={answer} question={question} />}
					shown={message.n === spot.n}
					workspace={workspace}
				/>
			);
		},
		[answer, missing, offeredOn, press, questionOf, run, spot.n, t, team, thing, workspace],
	);
	const reveal = useMemo(
		() => (spot.n === spot.root ? undefined : { key: keyOf(spot), visit: `${screen}/${spot.n}` }),
		[screen, spot],
	);
	return (
		<Conversation
			above={
				<>
					<MessageRow
						beside={beside}
						message={first}
						retry={retry}
						run={run}
						shown={false}
						steer={steer}
						team={team}
						workspace={workspace}
					/>
					{first.replies === 0 ? null : (
						<Marker.Root className={styles.divider}>
							<Marker.Label>{t("replies", first.replies)}</Marker.Label>
						</Marker.Root>
					)}
				</>
			}
			canWrite={held.can.write !== undefined}
			held={held}
			label={t("threadMessages")}
			list={list}
			markError={markError}
			more={more}
			moreAfter={replies.moreAfter}
			name="thread"
			onAtEnd={setAtEnd}
			placeholder={t("writeInThread")}
			renderRow={renderRow}
			reveal={reveal}
			root={spot.root}
			question={questions.find(({ state }) => state === "open")}
			run={run}
			team={team}
			rows={rows}
			start={null}
			thing={thing}
			workspace={workspace}
		/>
	);
}
