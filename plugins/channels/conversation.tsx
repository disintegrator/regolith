// A list of messages over a composer of its own: what a channel's top level and its threads share, in its own view and
// beside a session.
import { Button } from "@earendil-works/elanor-react";
import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ErrorLine, type Held, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { TranscriptColumn, TranscriptDock } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, type RefObject, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import styles from "./channel.module.css";
import type { ChannelId, ChannelKind, Message, Question, RunCard, TeamCard } from "./contract.ts";
import { MessageList, type MessageListHandle } from "./message-list.tsx";
import { keyOf, numberOf } from "./message-row.tsx";
import { messages } from "./messages.ts";
import { ReplyComposer } from "./reply-composer.tsx";
import type { Retry } from "./run-card.tsx";
import type { Steer } from "./team-panel.tsx";

/** A channel as it is held for what may be done in it; what it says is held by each level. */
type HeldChannel = Held<(typeof ChannelKind)["contract"], readonly []>;

/** A channel, and where it is seen from. */
export type ChannelSeen = {
	readonly held: HeldChannel;
	readonly workspace: WorkspaceId;
	readonly thing: ChannelId;
};

/** Tries a run again; none for a reader who may not post. */
export function useRetry(held: HeldChannel): Retry | undefined {
	const { write } = held.can;
	return useMemo(() => write && ((root, ctx) => write.tryAgain({ root }, ctx)), [write]);
}

/** What the reader may do with the channel's teams. */
export function useSteer(held: HeldChannel): Steer | undefined {
	const { read, write, manage } = held.can;
	const manages = manage !== undefined;
	return useMemo(
		() =>
			read && {
				hold: (root, how, ctx) => read.holdTeam({ root, how }, ctx),
				goOn: write && ((root, id, ctx) => write.goOnTeam({ root, ...(id === undefined ? {} : { id }) }, ctx)),
				manages,
			},
		[manages, read, write],
	);
}

export type Rows<Row> = { readonly rows: readonly Row[]; readonly moreAfter: boolean };
export type More = (args: { readonly to?: number }, ctx: Context) => Promise<unknown>;

/** A list of messages, what is above it, and the composer under it. */
export function Conversation<Row extends Message>({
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
	team,
	question,
	list,
}: ChannelSeen & {
	/** Whose thread this is; 0: the top level. */
	readonly root: number;
	readonly name: "channel" | "thread";
	readonly label: string;
	readonly rows: readonly Row[];
	readonly renderRow: (row: Row, previous: Row | undefined) => ReactNode;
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
	/** The team of the thread, and the question it waits for an answer to. */
	readonly team?: TeamCard | undefined;
	readonly question?: Question | undefined;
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
					// The one before it too: without that it isn't drawn.
					await more(key === undefined ? {} : { to: Math.max(1, numberOf(key) - 1) }, ctx);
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
	const oldest = rows[moreAfter ? 1 : 0]?.n;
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
			<p className={styles.edge} role="status">
				{t("loadingEarlier")}
			</p>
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
						lookup={(requestId, ctx) => write.lookup({ requestId }, ctx)}
						post={(parts, ctx, more) => write.post({ root, parts, audience: "everyone", ...more }, ctx)}
						question={question}
						root={root}
						run={work}
						team={team}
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
export function Line({ children }: { readonly children: ReactNode }) {
	return (
		<TranscriptColumn>
			<p className={styles.edge} role="status">
				{children}
			</p>
		</TranscriptColumn>
	);
}

export function Failed({ error }: { readonly error: string }) {
	return (
		<TranscriptColumn>
			<div className={styles.edge}>
				<ErrorLine text={error} />
			</div>
		</TranscriptColumn>
	);
}

/** Whether the page is in front: what comes in a hidden tab isn't seen. */
export function useVisible(): boolean {
	return useSyncExternalStore(onVisibility, () => document.visibilityState === "visible");
}

function onVisibility(listener: () => void): () => void {
	document.addEventListener("visibilitychange", listener);
	return () => document.removeEventListener("visibilitychange", listener);
}
