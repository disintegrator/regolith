// A channel's view: its top level, or one of its threads, each a list of messages over a composer of its own.
import { EmptyState, IconButton } from "@earendil-works/elanor-react";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	ArrowBackIcon,
	NotAvailable,
	type ThingViewProps,
	TitleRow,
	useLinks,
	useMessages,
	useScreenId,
	useThing,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "./channel.module.css";
import { continues } from "./continues.ts";
import { ChannelKind, type RunCard, type TeamCard, type TopMessage } from "./contract.ts";
import { Conversation, Failed, Line, type Rows, useRetry, useSteer, useVisible } from "./conversation.tsx";
import { useWayIn } from "./home.ts";
import { useMarkSeen } from "./mark-seen.ts";
import type { MessageListHandle } from "./message-list.tsx";
import { MessageRow } from "./message-row.tsx";
import { messages } from "./messages.ts";
import { OpenThread } from "./open-thread.tsx";
import { type Spot, spotRoute } from "./spot-route.ts";
import { useReading } from "./unread.ts";

/** The view itself reads nothing: each level holds what it shows, so a link to a thread loads no top level. */
export const CHANNEL_READ = [] as const;
const TOP_READ = ["messages", "runs", "teams"] as const;

type ViewProps = ThingViewProps<typeof ChannelKind, typeof CHANNEL_READ, Spot>;

export function ChannelScreen(props: ViewProps) {
	const { route, workspace: seenFrom, thing: channel } = props;
	const spot = route.value;
	const screen = useScreenId();
	const way = useWayIn(seenFrom, channel)?.workspace;
	const links = useLinks();
	useEffect(() => {
		// One address for each reader, by which the sidebar marks the channel: the same step, put right.
		if (way !== undefined && way !== seenFrom)
			links.replace(
				{ kind: "thing", workspace: way, thing: channel },
				{ kind: "app", app: CodingApp, piece: spotRoute.format(spot) },
			);
	}, [channel, links, seenFrom, spot, way]);
	// The history entries a press here made for a thread: the entry before each is the top level the reader left.
	const opened = useRef({ next: false, screens: new Set<string>() });
	const open = useCallback(
		(n: number) => {
			opened.current.next = true;
			route.go({ root: n, n });
		},
		[route],
	);
	useEffect(() => {
		if (spot !== undefined && opened.current.next) opened.current.screens.add(screen);
		opened.current.next = false;
	}, [screen, spot]);
	if (spot === undefined) return <TopLevel {...props} onOpen={open} />;
	const leave = () => {
		// Back, so that the reader finds the top level where they left it.
		if (opened.current.screens.has(screen)) history.back();
		else route.go(undefined);
	};
	const { held, workspace, thing } = props;
	return (
		<OpenThread
			go={route.go}
			head={<ThreadHead onLeave={leave} />}
			held={held}
			key={spot.root}
			spot={spot}
			thing={thing}
			workspace={workspace}
		/>
	);
}

function TopLevel(props: ViewProps & { readonly onOpen: (n: number) => void }) {
	const { workspace, thing } = props;
	const { t } = useMessages(messages);
	const top = useThing(ChannelKind, workspace, thing, TOP_READ);
	return (
		<div className={styles.view} data-channel-view="channel">
			{top.kind === "loading" ? (
				<Line>{t("loading")}</Line>
			) : top.kind === "unavailable" ? (
				<NotAvailable />
			) : top.kind === "failed" ? (
				<Failed error={top.error} />
			) : (
				<TopMessages
					{...props}
					messages={top.held.data.messages}
					runs={top.held.data.runs.rows}
					teams={top.held.data.teams.rows}
				/>
			)}
		</div>
	);
}

function TopMessages({
	held,
	workspace,
	thing,
	onOpen,
	messages: { rows: newestFirst, moreAfter },
	runs,
	teams,
}: ViewProps & {
	readonly onOpen: (n: number) => void;
	readonly messages: Rows<TopMessage>;
	readonly runs: readonly RunCard[];
	readonly teams: readonly TeamCard[];
}) {
	const { t } = useMessages(messages);
	const rows = useMemo(() => newestFirst.toReversed(), [newestFirst]);
	const [atEnd, setAtEnd] = useState(false);
	const reading = useReading(thing);
	// Its end is the end of the channel: what came in its threads shows here by their number of replies.
	const newest = Math.max(reading?.newest ?? 0, rows.at(-1)?.n ?? 0);
	const visible = useVisible();
	const markError = useMarkSeen(workspace, thing, atEnd && visible ? newest : 0);
	const runOf = useMemo(() => new Map(runs.map((run) => [run.root, run])), [runs]);
	const teamOf = useMemo(() => new Map(teams.map((team) => [team.root, team])), [teams]);
	const retry = useRetry(held);
	const steer = useSteer(held);
	const list = useRef<MessageListHandle>(null);
	const renderRow = useCallback(
		(message: TopMessage, previous: TopMessage | undefined) => (
			<MessageRow
				joined={
					previous?.replies === 0 &&
					!runOf.has(previous.n) &&
					!teamOf.has(previous.n) &&
					continues(previous, message)
				}
				message={message}
				onOpen={onOpen}
				replies={message.replies}
				retry={retry}
				run={runOf.get(message.n)}
				shown={false}
				steer={steer}
				team={teamOf.get(message.n)}
				workspace={workspace}
			/>
		),
		[onOpen, retry, runOf, steer, teamOf, workspace],
	);
	return (
		<Conversation
			canWrite={held.can.write !== undefined}
			held={held}
			label={t("channelMessages")}
			list={list}
			markError={markError}
			more={held.can.read?.more}
			moreAfter={moreAfter}
			name="channel"
			onAtEnd={setAtEnd}
			placeholder={t("writeInChannel")}
			renderRow={renderRow}
			root={0}
			rows={rows}
			start={
				rows.length === 0 ? (
					<EmptyState.Root className={styles.empty}>
						<EmptyState.Copy>
							<EmptyState.Title level={2}>{t("emptyTitle")}</EmptyState.Title>
							<EmptyState.Description className={styles.intro}>
								{t(held.can.write === undefined ? "emptyRead" : "emptyWrite")}
							</EmptyState.Description>
						</EmptyState.Copy>
					</EmptyState.Root>
				) : (
					<p className={styles.edge}>{t("channelStart")}</p>
				)
			}
			thing={thing}
			workspace={workspace}
		/>
	);
}

function ThreadHead({ onLeave }: { readonly onLeave: () => void }) {
	const { t } = useMessages(messages);
	return (
		<TitleRow
			level={2}
			mark={
				<IconButton
					aria-label={t("backToChannel")}
					data-leave-thread=""
					hierarchy="tertiary"
					density="default"
					onClick={onLeave}
				>
					<ArrowBackIcon />
				</IconButton>
			}
			name={t("thread")}
		/>
	);
}
