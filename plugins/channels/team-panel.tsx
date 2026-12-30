// The card of a thread's team, on the thread's first message: where the work stands in one word, what a person has to do,
// and what may be done with the team. What it says is the record's; which session somebody may open is the session's.
import { Button } from "@earendil-works/elanor-react";
import type { Context, SessionId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	ConfirmSheet,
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
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { memo, type ReactNode, useCallback, useId, useState } from "react";
import type { TeamCard } from "./contract.ts";
import { messages } from "./messages.ts";
import { QuietLink } from "./quiet-link.tsx";
import styles from "./run-card.module.css";
import { isGoing, standingOf, type TeamStanding, waitsFor } from "./team-standing.ts";

/** What the reader may do with the channel's teams. */
export type Steer = {
	readonly hold: (root: number, how: "pause" | "end", ctx: Context) => Promise<unknown>;
	/** Left out: they may not write here. */
	readonly goOn: ((root: number, id: number | undefined, ctx: Context) => Promise<unknown>) | undefined;
	/** Whether they manage the channel. */
	readonly manages: boolean;
};

const WORDS = {
	checking: "headChecking",
	"could-not-start": "headCouldNotStart",
	"needs-you": "headNeedsYou",
	paused: "headPaused",
	starting: "headStarting",
	working: "headWorking",
	partial: "headPartial",
	done: "headDone",
	failed: "headFailed",
	ended: "headEnded",
} as const satisfies Record<TeamStanding, string>;

const ICONS: Readonly<Record<TeamStanding, ReactNode>> = {
	checking: <WorkingMark working={false} />,
	"could-not-start": <WarningIcon />,
	"needs-you": <InboxIcon />,
	paused: <StopCircleIcon />,
	starting: <WorkingMark working />,
	working: <WorkingMark working />,
	partial: <WarningIcon />,
	done: <TaskAltIcon />,
	failed: <ErrorIcon />,
	ended: <StopCircleIcon />,
};

type Attention = TeamCard["attention"][number];

/** What each reason says, and what the button beside it is called: none where only ending the team is left. */
const REASONS = {
	asks: ["needsAsks", undefined],
	"outside-input": ["needsOutside", "letGoOn"],
	stopped: ["needsStopped", "letGoOn"],
	"main-changed": ["needsOther", "checkAgain"],
	"seat-archived": ["needsArchived", "checkAgain"],
	"seat-moved": ["needsMoved", "checkAgain"],
	"seat-gone": ["needsGone", undefined],
	undelivered: ["needsDelivery", "retry"],
	unreachable: ["needsRun", "retry"],
	unclaimed: ["needsUptake", "retry"],
	"no-result": ["needsResult", "retry"],
	"rights-kept": ["needsRightsBack", "retry"],
	// Resume is under it.
	"much-work": ["needsLimit", undefined],
} as const;

const SETUP_WHY: Readonly<Record<string, "seatRefused" | "seatInterrupted" | "seatUncertainWhy" | "seatRightsLost">> = {
	refused: "seatRefused",
	interrupted: "seatInterrupted",
	uncertain: "seatUncertainWhy",
	"right-lost:make": "seatRightsLost",
	"right-lost:send": "seatRightsLost",
	"right-lost:request": "seatRightsLost",
};

/** The handle's name of a seat, or what the facilitator is called. */
function useSeatName(card: TeamCard): (seat: string) => string {
	const { t } = useMessages(messages);
	return (seat) => {
		const its = card.seats.find((each) => each.seat === seat);
		return its === undefined ? t("facilitator") : `@${its.name}`;
	};
}

/** The required checks an answer goes without, in words; "": none. */
export function useMissing(): (card: TeamCard) => string {
	const { t } = useMessages(messages);
	return useCallback(
		({ missing, seats }) => {
			const all = missing.map(({ check, why, seat }) => {
				const name = seats.find((each) => each.seat === seat)?.name ?? "";
				return t(
					why === "blocked" ? "checkBlocked" : why === "stopped" ? "checkStopped" : "checkLeft",
					check,
					name,
				);
			});
			return all.length === 0 ? "" : t("notChecked", all.join("; "));
		},
		[t],
	);
}

export const TeamPanel = memo(function TeamPanel({
	card,
	steer,
	onOpen,
}: {
	readonly card: TeamCard;
	readonly steer: Steer | undefined;
	/** Opens the thread, at one of its messages; left out: it is open. */
	readonly onOpen?: ((n: number) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const me = useMe();
	const heading = useId();
	const standing = standingOf(card);
	const lines = useLines(card, standing);
	const isStarter = me?.kind === "person" && me.person === card.startedBy.person;
	const answersForIt = steer !== undefined && (isStarter || steer.manages);
	const goOn = steer?.goOn;
	const isOver = !isGoing(card) && card.outcome !== "unconfirmed";
	return (
		<section aria-labelledby={heading} className={styles.card} data-team={standing}>
			<div className={styles.line}>
				<span aria-hidden="true" className={styles.icon}>
					{ICONS[standing]}
				</span>
				<span className={styles.standing} id={heading} role="status">
					{t(WORDS[standing])}
				</span>
				<span className={styles.members}>
					{`${t("team")}: ${card.seats
						.map(({ name }) => `@${name}`)
						.toSorted()
						.join(", ")}`}
				</span>
			</div>
			{lines.map((line) => (
				<p className={styles.detail} key={line}>
					{line}
				</p>
			))}
			{standing === "needs-you"
				? waitsFor(card).map((each) => (
						<Needs
							answersForIt={answersForIt}
							card={card}
							goOn={goOn}
							key={each.id}
							onOpen={onOpen}
							reason={each}
						/>
					))
				: null}
			<div className={styles.actions}>
				{standing === "could-not-start" && isStarter && goOn !== undefined ? (
					<Act act={(ctx) => goOn(card.root, undefined, ctx)} name="retry" />
				) : null}
				{answersForIt && isGoing(card) && card.wokenAt !== 0 ? (
					card.dispatch === "open" ? (
						<Act act={(ctx) => steer.hold(card.root, "pause", ctx)} name="pause" />
					) : goOn !== undefined ? (
						<Act act={(ctx) => goOn(card.root, undefined, ctx)} name="resume" />
					) : null
				) : null}
				{isOver && card.answerAt !== 0 && onOpen !== undefined ? (
					<Button density="compact" hierarchy="secondary" onClick={() => onOpen(card.root)}>
						{t("openTheAnswer")}
					</Button>
				) : null}
				<Sessions card={card} />
				{answersForIt && !isOver ? <End end={(ctx) => steer.hold(card.root, "end", ctx)} /> : null}
			</div>
		</section>
	);
});

/** What the card says under its heading. */
function useLines(card: TeamCard, standing: TeamStanding): readonly string[] {
	const { t } = useMessages(messages);
	const nameOf = useSeatName(card);
	const missing = useMissing()(card);
	const blocked = card.parts.filter(({ state }) => state === "blocked");
	const paused = card.pausedBy === null ? [] : [t("teamPausedBy", card.pausedBy.name)];
	switch (standing) {
		case "checking":
			return [t("teamChecks")];
		case "could-not-start":
			return [
				...card.setup.failed.map(({ seat, reason }) => t(SETUP_WHY[reason] ?? "seatNotReady", nameOf(seat))),
				...waitsFor(card).map(({ seat }) => t("needsRightsBack", nameOf(seat))),
			];
		case "starting":
			return [t("teamSettingUp", card.setup.ready, card.setup.of)];
		case "needs-you":
			return card.outcome === "none" ? paused : [];
		case "paused": {
			const { length } = card.running;
			return [...paused, ...(length === 0 ? [] : [t("teamFinishing", length)])];
		}
		case "working": {
			if (card.writing !== 0) return [t("teamWrites")];
			const atWork = card.parts.filter(({ state }) => state === "claimed" || state === "queued").length;
			const now =
				card.now !== null
					? t("memberDoes", card.seats.find(({ seat }) => seat === card.now!.seat)?.name ?? "", card.now.purpose)
					: atWork > 1
						? t("teamAtWork", atWork, card.seats.length)
						: t("teamPlans");
			return [
				now,
				...blocked.map(({ seat }) => t("memberBlocked", card.seats.find((each) => each.seat === seat)?.name ?? "")),
			];
		}
		case "partial":
			return [missing === "" ? t("teamPartial") : missing];
		case "done":
			return [t("teamDone")];
		case "failed":
			return [t("teamFailed"), ...(missing === "" ? [] : [missing])];
		case "ended": {
			const left = card.attention
				.filter(({ about }) => about === "stop-unconfirmed")
				.map(({ seat }) => nameOf(seat));
			return [
				t("teamEndedBy", card.endedBy?.name ?? ""),
				...(left.length === 0 ? [] : [t("mayStillWork", left.join(", "))]),
				t("programsUnseen"),
			];
		}
	}
}

/** One thing that waits for a person, with what may be done about it. */
function Needs({
	card,
	reason,
	goOn,
	answersForIt,
	onOpen,
}: {
	readonly card: TeamCard;
	readonly reason: Attention;
	readonly goOn: Steer["goOn"];
	readonly answersForIt: boolean;
	readonly onOpen: ((n: number) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const name = useSeatName(card)(reason.seat);
	const { id, about, who, text } = reason;
	const session = card.sessions.find(({ seat }) => seat === reason.seat)?.session;
	const known = about in REASONS ? REASONS[about as keyof typeof REASONS] : undefined;
	const [says, act] =
		about === "question"
			? [text ?? "", undefined]
			: about === "right-lost"
				? [who === undefined ? t("needsSomeRight") : t("needsRight", who), "checkAgain" as const]
				: about === "answer-unconfirmed"
					? [t("needsConfirm"), "retry" as const]
					: about === "not-rechecked"
						? [t("needsCompared"), undefined]
						: known === undefined
							? [t("needsLook"), undefined]
							: [t(known[0], name), known[1]];
	// Whoever wrote to a session from outside could else approve it themselves.
	const theirs = about === "outside-input" || about === "right-lost" ? answersForIt : true;
	return (
		<div className={styles.needs} data-team-needs={about}>
			<p className={styles.detail}>{says}</p>
			<div className={styles.actions}>
				{about === "question" && onOpen !== undefined ? (
					<Button density="compact" hierarchy="secondary" onClick={() => onOpen(card.root)}>
						{t("answerIt")}
					</Button>
				) : null}
				{act !== undefined && goOn !== undefined && theirs ? (
					<Act act={(ctx) => goOn(card.root, id, ctx)} name={act} />
				) : null}
				{about !== "question" && session !== undefined ? (
					<SessionLink name={t("openSession")} session={session} />
				) : null}
			</div>
		</div>
	);
}

function Act({
	act,
	name,
}: {
	readonly act: (ctx: Context) => Promise<unknown>;
	readonly name: "retry" | "pause" | "resume" | "letGoOn" | "checkAgain";
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	return (
		<>
			<Button
				data-team-act={name}
				density="compact"
				hierarchy="secondary"
				onClick={() => void action.run(act)}
				pending={action.pending}
			>
				{t(name)}
			</Button>
			<ErrorLine text={action.error} />
		</>
	);
}

function End({ end }: { readonly end: (ctx: Context) => Promise<unknown> }) {
	const { t } = useMessages(messages);
	const [asked, setAsked] = useState(false);
	return (
		<>
			<Button data-team-act="end" density="compact" hierarchy="tertiary" onClick={() => setAsked(true)}>
				{t("endTeam")}
			</Button>
			{asked ? (
				<ConfirmSheet
					act={t("endTeam")}
					danger
					data={{ "data-team-end": "" }}
					onClose={() => setAsked(false)}
					onConfirm={async (ctx) => {
						await end(ctx);
					}}
					text={t("endTeamText")}
					title={t("endTeamTitle")}
				/>
			) : null}
		</>
	);
}

/** The ways to the team's sessions, held only while they are shown. */
function Sessions({ card }: { readonly card: TeamCard }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	const list = useId();
	const nameOf = useSeatName(card);
	if (card.sessions.length === 0) return null;
	return (
		<>
			<Button
				aria-controls={list}
				aria-expanded={open}
				data-team-sessions=""
				density="compact"
				hierarchy="tertiary"
				onClick={() => setOpen(!open)}
			>
				{t("showSessions")}
			</Button>
			{open ? (
				<span className={styles.actions} id={list}>
					{card.sessions.map(({ seat, session }) => (
						<SessionLink key={seat} name={nameOf(seat)} session={session} />
					))}
				</span>
			) : null}
		</>
	);
}

const NOTHING = [] as const;

/** To a session, for who may open it; the others are told that they can't. */
function SessionLink({ session, name }: { readonly session: SessionId; readonly name: string }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const held = useWorkspace(session, NOTHING);
	if (held.kind === "loading") return null;
	if (held.kind !== "ready") return <span>{`${name} (${t("sessionNotYours")})`}</span>;
	return (
		<QuietLink
			data-team-session=""
			href={links.href({ kind: "workspace", workspace: session }, { kind: "app", app: CodingApp })}
		>
			{name}
		</QuietLink>
	);
}
