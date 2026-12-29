// A channel's view: its top level, or one of its threads, each a list of messages over a composer of its own.
import { Button, EmptyState, IconButton } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	ArrowBackIcon,
	ErrorLine,
	NotAvailable,
	type ThingViewProps,
	useAction,
	useHeld,
	useMessages,
	useScreenId,
	useThing,
} from "@earendil-works/pi-roam/v1/web";
import { TranscriptColumn, TranscriptDock } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import styles from "./channel.module.css";
import { type Action, ChannelKind, type Message, type RunCard, Thread, type TopMessage } from "./contract.ts";
import { useMarkSeen } from "./mark-seen.ts";
import { MessageList, type MessageListHandle } from "./message-list.tsx";
import { keyOf, MessageRow, numberOf } from "./message-row.tsx";
import { messages } from "./messages.ts";
import { OfferedActions, type Press } from "./offered-actions.tsx";
import { ReplyComposer } from "./reply-composer.tsx";
import type { Retry } from "./run-card.tsx";
import type { Spot } from "./spot-route.ts";
import { readByThread, useReading } from "./unread.ts";

/** The view itself reads nothing: each level holds what it shows, so a link to a thread loads no top level. */
export const CHANNEL_READ = [] as const;
const TOP_READ = ["messages", "runs"] as const;
const THREAD_READ = ["first", "run", "replies", "actions"] as const;

type ViewProps = ThingViewProps<typeof ChannelKind, typeof CHANNEL_READ, Spot>;

export function ChannelScreen(props: ViewProps) {
	const { route } = props;
	const spot = route.value;
	const screen = useScreenId();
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
	return <OpenThread {...props} key={spot.root} onLeave={leave} spot={spot} />;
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
				<TopMessages {...props} messages={top.held.data.messages} runs={top.held.data.runs.rows} />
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
}: ViewProps & {
	readonly onOpen: (n: number) => void;
	readonly messages: Rows<TopMessage>;
	readonly runs: readonly RunCard[];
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
	const retry = useRetry(held);
	const list = useRef<MessageListHandle>(null);
	const renderRow = useCallback(
		(message: TopMessage) => (
			<MessageRow
				message={message}
				onOpen={onOpen}
				replies={message.replies}
				retry={retry}
				run={runOf.get(message.n)}
				shown={false}
				workspace={workspace}
			/>
		),
		[onOpen, retry, runOf, workspace],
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
							<EmptyState.Description>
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

function OpenThread(props: ViewProps & { readonly spot: NonNullable<Spot>; readonly onLeave: () => void }) {
	const { workspace, thing, spot, onLeave } = props;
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
				<IconButton aria-label={t("backToChannel")} data-leave-thread="" hierarchy="tertiary" onClick={onLeave}>
					<ArrowBackIcon />
				</IconButton>
				<h2 className={styles.title}>{t("thread")}</h2>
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
	route,
}: ViewProps & {
	readonly spot: NonNullable<Spot>;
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
		reading !== undefined && atEnd && visible ? readByThread(reading, [first.n, ...rows.map(({ n }) => n)]) : 0;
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
				else if (ctx.abortSignal?.aborted !== true) route.go(went);
			}),
		[route, spot.root, write],
	);
	const renderRow = useCallback(
		(message: Message) => {
			const offered = offeredOn.get(message.n);
			return (
				<MessageRow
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
			above={<MessageRow message={first} retry={retry} run={run} shown={false} workspace={workspace} />}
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

/** Tries a run again; none for a reader who may not post. */
function useRetry(held: ViewProps["held"]): Retry | undefined {
	const { write } = held.can;
	return useMemo(() => write && ((root, ctx) => write.tryAgain({ root }, ctx)), [write]);
}

type Rows<Row> = { readonly rows: readonly Row[]; readonly moreAfter: boolean };
type More = (args: { readonly to?: number }, ctx: Context) => Promise<unknown>;

/** A list of messages, what is above it, and the composer under it. */
function Conversation<Row extends Message>({
	held,
	workspace,
	thing,
	root,
	name,
	label,
	rows,
	renderRow,
	above,
	start,
	moreAfter,
	more,
	reveal,
	onAtEnd,
	canWrite,
	placeholder,
	markError,
	run: work,
	list,
}: Pick<ViewProps, "held" | "workspace" | "thing"> & {
	/** Whose thread this is; 0: the top level. */
	readonly root: number;
	readonly name: "channel" | "thread";
	readonly label: string;
	readonly rows: readonly Row[];
	readonly renderRow: (row: Row) => ReactNode;
	/** What stands over every message, also over those not loaded yet. */
	readonly above?: ReactNode;
	/** What stands over the first message once it is loaded. */
	readonly start: ReactNode;
	readonly moreAfter: boolean;
	readonly more: More | undefined;
	readonly reveal?: { readonly key: string; readonly visit: string } | undefined;
	readonly onAtEnd: (atEnd: boolean) => void;
	readonly canWrite: boolean;
	readonly placeholder: string;
	readonly markError: string | undefined;
	/** The work of the thread, which a reply can go to. */
	readonly run?: RunCard | undefined;
	readonly list: RefObject<MessageListHandle | null>;
}) {
	const { t } = useMessages(messages);
	const older = useAction();
	const { run } = older;
	const loading = useRef(false);
	const refused = useRef(false);
	const loadEarlier = useCallback(
		(key?: string) => {
			// The list asks as it is scrolled and laid out, also before a load under way or one that failed is drawn.
			if (more === undefined || loading.current || refused.current) return;
			loading.current = true;
			void run(async (ctx) => {
				try {
					await more(key === undefined ? {} : { to: numberOf(key) }, ctx);
				} catch (error) {
					refused.current = true;
					throw error;
				} finally {
					loading.current = false;
				}
			});
		},
		[more, run],
	);
	const retry = () => {
		refused.current = false;
		loadEarlier();
	};
	const oldest = rows[0]?.n;
	const reaches = useCallback((key: string) => oldest !== undefined && oldest <= numberOf(key), [oldest]);
	const write = held.can.write;
	const edge =
		older.error !== undefined ? (
			<div className={styles.edge}>
				<ErrorLine text={older.error} />
				<Button density="compact" hierarchy="tertiary" onClick={retry}>
					{t("retry")}
				</Button>
			</div>
		) : moreAfter ? (
			<p className={styles.edge}>{t("loadingEarlier")}</p>
		) : (
			start
		);
	return (
		<>
			<MessageList
				canLoadEarlier={moreAfter && !older.pending && older.error === undefined}
				hasEarlier={moreAfter}
				keyOf={keyOf}
				label={label}
				loadEarlier={loadEarlier}
				name={name}
				onAtEnd={onAtEnd}
				ref={list}
				renderRow={renderRow}
				reaches={reaches}
				reveal={reveal}
				rows={rows}
				top={
					<>
						{above}
						{edge}
					</>
				}
			/>
			<ErrorLine text={markError} />
			<TranscriptDock>
				{canWrite && write !== undefined ? (
					<ReplyComposer
						channel={thing}
						onSent={() => list.current?.toEnd()}
						placeholder={placeholder}
						post={(parts, ctx) => write.post({ root, parts, audience: "everyone" }, ctx)}
						root={root}
						run={work}
						workspace={workspace}
					/>
				) : (
					<p className={styles.readOnly}>{t("readOnly")}</p>
				)}
			</TranscriptDock>
		</>
	);
}

/** A line in a list's place. */
function Line({ children }: { readonly children: ReactNode }) {
	return (
		<TranscriptColumn>
			<p className={styles.edge} role="status">
				{children}
			</p>
		</TranscriptColumn>
	);
}

function Failed({ error }: { readonly error: string }) {
	return (
		<TranscriptColumn>
			<ErrorLine text={error} />
		</TranscriptColumn>
	);
}

/** Whether the page is in front: what comes in a hidden tab isn't seen. */
function useVisible(): boolean {
	return useSyncExternalStore(onVisibility, () => document.visibilityState === "visible");
}

function onVisibility(listener: () => void): () => void {
	document.addEventListener("visibilitychange", listener);
	return () => document.removeEventListener("visibilitychange", listener);
}
