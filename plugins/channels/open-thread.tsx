// One thread of a channel: its first message with its card, its replies and their buttons, and a composer. The channel's
// own view shows it, and the pane beside a session.
import { Marker } from "@earendil-works/elanor-react";
import { NotAvailable, useHeld, useMessages, useScreenId } from "@earendil-works/pi-roam/v1/web";
import { TranscriptColumn } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import styles from "./channel.module.css";
import { continues } from "./continues.ts";
import { type Action, type Message, type RunCard, Thread, type TopMessage } from "./contract.ts";
import {
	type ChannelSeen,
	Conversation,
	Failed,
	Line,
	type More,
	type Rows,
	useRetry,
	useVisible,
} from "./conversation.tsx";
import { useMarkSeen } from "./mark-seen.ts";
import type { MessageListHandle } from "./message-list.tsx";
import { keyOf, MessageRow } from "./message-row.tsx";
import { messages } from "./messages.ts";
import { OfferedActions, type Press } from "./offered-actions.tsx";
import type { Spot } from "./spot-route.ts";
import { readByThread, useReading } from "./unread.ts";

const THREAD_READ = ["first", "run", "replies", "actions"] as const;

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
			const { first, run, replies, actions } = thread.held.data;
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
						replies={replies}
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
	replies,
	actions,
	more,
	screen,
	go,
	beside,
}: OpenThreadProps & {
	readonly first: TopMessage;
	readonly run: RunCard | undefined;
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
	const renderRow = useCallback(
		(message: Message, previous: Message | undefined) => {
			const offered = offeredOn.get(message.n);
			return (
				<MessageRow
					joined={previous !== undefined && !offeredOn.has(previous.n) && continues(previous, message)}
					message={message}
					offered={
						offered && (
							<OfferedActions channel={thing} actions={offered} press={press} run={run} workspace={workspace} />
						)
					}
					shown={message.n === spot.n}
					workspace={workspace}
				/>
			);
		},
		[offeredOn, press, run, spot.n, thing, workspace],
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
			run={run}
			rows={rows}
			start={null}
			thing={thing}
			workspace={workspace}
		/>
	);
}
