// The card of a thread's work, on the thread's first message: where the work stands, and the way into its session. The
// standing is the run's. The session's name is read from the session itself, so whoever may not open it learns none, and
// no worker starts for it.
import { Button } from "@earendil-works/elanor-react";
import type { Context, SessionId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	CloseIcon,
	ErrorIcon,
	ErrorLine,
	InboxIcon,
	StopCircleIcon,
	TaskAltIcon,
	useAction,
	useLinks,
	useMe,
	useMessages,
	useWorkspace,
	WarningIcon,
} from "@earendil-works/pi-roam/v1/web";
import { useFailureWords } from "@earendil-works/pi-roam/v1/web/sessions";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { memo, type ReactNode, useId } from "react";
import { type Reason, REASONS, type RunCard as Run, type Standing } from "./contract.ts";
import { msUntil, useMessageTime } from "./message-time.ts";
import { messages } from "./messages.ts";
import { QuietLink } from "./quiet-link.tsx";
import styles from "./run-card.module.css";

/** Tries the run of thread `root` again. */
export type Retry = (root: number, ctx: Context) => Promise<unknown>;

export const RunCard = memo(function RunCard({
	run,
	retry,
	beside,
}: {
	readonly run: Run;
	readonly retry?: Retry | undefined;
	/** It is shown beside its session, which needs no way to itself. */
	readonly beside?: boolean | undefined;
}) {
	const { t } = useMessages(messages);
	const heading = useId();
	const { standing, session } = run;
	const details = useDetails(run);
	return (
		<section aria-labelledby={heading} className={styles.card} data-run={standing}>
			<div className={styles.summary}>
				<div className={styles.line}>
					<span aria-hidden="true" className={styles.icon}>
						{ICONS[standing]}
					</span>
					<span className={styles.standing} id={heading} role="status">
						{t(WORDS[standing])}
					</span>
					<span className={styles.handle} title={`@${run.handle.name}`}>{`@${run.handle.name}`}</span>
				</div>
				{session === null || beside === true || standing === "gone" ? null : (
					<SessionLink asks={standing === "needs-you"} session={session} />
				)}
			</div>
			{details.map((line) => (
				<p className={styles.detail} key={line}>
					{line}
				</p>
			))}
			{standing === "could-not-start" && retry !== undefined ? <TryAgain retry={retry} run={run} /> : null}
		</section>
	);
});

const WORDS = {
	starting: "runStarting",
	working: "runWorking",
	"needs-you": "runNeedsYou",
	settled: "runSettled",
	failed: "runFailed",
	stopped: "runStopped",
	"could-not-start": "runCouldNotStart",
	gone: "runGone",
} as const satisfies Record<Standing, string>;

const ICONS: Readonly<Record<Standing, ReactNode>> = {
	starting: <WorkingMark working />,
	working: <WorkingMark working />,
	"needs-you": <InboxIcon />,
	settled: <TaskAltIcon />,
	failed: <ErrorIcon />,
	stopped: <StopCircleIcon />,
	"could-not-start": <WarningIcon />,
	gone: <CloseIcon />,
};

/**
 * The words of the plugin's own reasons, by the standing they are given for: Pi Roam has codes of the same name, such as
 * `interrupted` for a run cut off while the model answered.
 */
const REASON_WORDS: Readonly<Partial<Record<Standing, Readonly<Partial<Record<Reason, OurWords>>>>>> = {
	"could-not-start": {
		interrupted: "whyInterrupted",
		refused: "whyRefused",
		"no-send": "whyNoSend",
		unreachable: "whyUnreachable",
		archived: "whyArchived",
	},
	failed: { worker: "whyWorker" },
	stopped: { archived: "whyArchived" },
};
type OurWords = "whyInterrupted" | "whyRefused" | "whyNoSend" | "whyUnreachable" | "whyArchived" | "whyWorker";

/** Why a run stands where it does, in words; undefined: there is no reason, or none a person would understand. */
export function useWhy(standing: Standing, reason: string): string | undefined {
	const { t } = useMessages(messages);
	const known = REASONS.find((each) => each === reason);
	const ours = known === undefined ? undefined : REASON_WORDS[standing]?.[known];
	const failure = useFailureWords(ours === undefined && standing === "failed" ? { reason } : undefined);
	return ours === undefined ? failure : t(ours);
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** What the card says under its standing, a line for each thing. */
function useDetails({ standing, reason, questions, wakesAt, waiting, declared, since }: Run): readonly string[] {
	const { t } = useMessages(messages);
	const why = useWhy(standing, reason);
	const time = useMessageTime();
	const lines: string[] = [];
	if (questions > 0) lines.push(t("runQuestions", questions));
	if (wakesAt !== null && standing === "working") {
		// A wake that is near is Pi trying a request again; one further off, the agent waiting for a time.
		const left = msUntil(wakesAt);
		lines.push(
			left < MINUTE_MS
				? t("runRetries")
				: t(
						left < DAY_MS ? "runWaitsUntil" : left < 7 * DAY_MS ? "runWaitsUntilDay" : "runWaitsUntilDate",
						wakesAt,
					),
		);
	}
	if (why !== undefined) lines.push(why);
	else if (standing === "failed") lines.push(t("runFailedWhy"));
	if (waiting) lines.push(t("runWaiting"));
	// Said of the time after the work, and dated by its settling: in any other standing the date would be another's.
	const { running, waitingFor } = standing === "settled" ? declared : NOTHING_DECLARED;
	if (running !== "") lines.push(t("stillRuns", running));
	if (waitingFor !== "") lines.push(t("waitsFor", waitingFor));
	// It can outlive its truth.
	if (running !== "" || waitingFor !== "") lines.push(t("saidAt", time(since).label));
	return lines;
}

const NOTHING_DECLARED = { running: "", waitingFor: "" };

const INFO = ["info"] as const;

/**
 * The way to the session. Its name, usually the first line of the message above, is said to a screen reader and in the
 * tooltip alone. For who has no role there, that it isn't available.
 */
function SessionLink({ session, asks }: { readonly session: SessionId; readonly asks: boolean }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const held = useWorkspace(session, INFO);
	if (held.kind === "loading") return <p className={styles.detail} data-run-session="loading" />;
	if (held.kind === "failed") return <ErrorLine text={held.error} />;
	if (held.kind === "unavailable")
		return (
			<p className={styles.detail} data-run-session="unavailable">
				{t("sessionUnavailable")}
			</p>
		);
	const name = held.held.data.info.name;
	const open = t("openSession");
	return (
		<QuietLink
			aria-label={name === "" ? open : `${open}: ${name}`}
			asks={asks}
			title={name || open}
			data-run-session="ready"
			href={links.href({ kind: "workspace", workspace: session }, { kind: "app", app: CodingApp })}
		>
			{open}
		</QuietLink>
	);
}

/** For the author of the message that started it: it goes out in their name. */
function TryAgain({ run, retry }: { readonly run: Run; readonly retry: Retry }) {
	const { t } = useMessages(messages);
	const me = useMe();
	const action = useAction();
	if (me?.kind !== "person" || me.person !== run.startedBy.person) return null;
	return (
		<>
			<Button
				data-run-retry=""
				density="compact"
				hierarchy="secondary"
				onClick={() => void action.run((ctx) => retry(run.root, ctx))}
				pending={action.pending}
			>
				{t("retry")}
			</Button>
			<ErrorLine text={action.error} />
		</>
	);
}
