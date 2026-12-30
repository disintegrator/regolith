// The composer of a channel's top level or of one of its threads. In a thread with work it starts with the work's handle,
// and says over the field, before anything is sent, whether a reply goes to the session or is talk among people. That
// part lives in the composer's own header, from where it reads what is written.
import { Composer, SegmentedControl } from "@earendil-works/elanor-react";
import type { Context, SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { MentionChip } from "@earendil-works/pi-roam/v1/web/mentions";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	Composer as MessageComposer,
	type ComposerHandle,
	type ComposerPart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import * as Predicate from "effect/Predicate";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "./channel.module.css";
import {
	type ChannelId,
	HandleMention,
	type Question,
	type RunCard,
	takesReplies,
	type TeamCard,
	type To,
} from "./contract.ts";
import { useHome } from "./home.ts";
import { messages } from "./messages.ts";
import { asPeople, ComposingContext } from "./people-mention.tsx";
import { safeSender } from "./safe-send.ts";
import { isGoing } from "./team-standing.ts";
import { asPlaces, placeOf, useStartable } from "./project-mention.tsx";

/** Files are left out: outside a session the composer keeps them for one the message would start. */
const SLOTS: readonly ComposerPart["slot"][] = ["suggestions"];

export function ReplyComposer({
	workspace,
	channel,
	root,
	run,
	team,
	question,
	placeholder,
	post,
	lookup,
	onSent,
}: {
	readonly workspace: WorkspaceId;
	readonly channel: ChannelId;
	/** Whose thread it writes in; 0: the top level. */
	readonly root: number;
	/** The work of the thread. */
	readonly run: RunCard | undefined;
	readonly placeholder: string;
	/** The team of the thread, and its open question. */
	readonly team?: TeamCard | undefined;
	readonly question?: Question | undefined;
	/** `more`: whom it is for, and the id it is known by. */
	readonly post: (parts: SendPart[], ctx: Context, more: More) => Promise<unknown>;
	/** Whether the post of that id came: its number, or null for never. */
	readonly lookup?: ((requestId: string, ctx: Context) => Promise<number | null>) | undefined;
	readonly onSent: () => void;
}) {
	const composing = useMemo(() => ({ workspace, channel }), [workspace, channel]);
	const where = useMemo(() => ({ workspace }), [workspace]);
	const composer = useRef<ComposerHandle>(null);
	const [sent, setSent] = useState(0);
	const clear = useCallback(() => composer.current?.fill(""), []);
	const handle = run?.handle.handle;
	const name = run?.handle.name ?? "";
	const session = run?.session ?? null;
	const takes = run !== undefined && takesReplies(run);
	// The same element while nothing in it changes: a new one draws the whole composer again.
	const isGlobal = useHome(workspace, channel)?.isGlobal === true;
	const { t } = useMessages(messages);
	const [safely] = useState(() => safeSender());
	/** The handles the line over the field named last, by their ids: what the writer knows they start. */
	const shown = useRef("");
	const onShown = useCallback((handles: string) => void (shown.current = handles), []);
	const [toTeam, setToTeam] = useState(true);
	const startsTeam = handle === undefined && team === undefined && !isGlobal;
	const taking = team !== undefined && isGoing(team);
	const header = useMemo(
		() =>
			team !== undefined ? (
				taking ? (
					<ToTeam {...{ toTeam, setToTeam }} asks={question !== undefined} />
				) : (
					<p className={styles.reaches} role="status">
						{t("teamOverHere")}
					</p>
				)
			) : startsTeam ? (
				<StartsTeam inThread={root !== 0} onShown={onShown} />
			) : handle !== undefined ? (
				<ReplyTo {...{ workspace, handle, name, session, takes, sent, clear }} />
			) : isGlobal ? (
				<StartsIn />
			) : undefined,
		[
			clear,
			handle,
			isGlobal,
			name,
			onShown,
			question,
			root,
			sent,
			session,
			startsTeam,
			t,
			taking,
			takes,
			team,
			toTeam,
			workspace,
		],
	);
	/** Whom a message is for. It throws what the writer has to read first. */
	const forWhom = (parts: readonly SendPart[]): More => {
		if (team !== undefined) {
			if (!taking || !toTeam) return { to: { kind: "people" } };
			const answers = question === undefined ? {} : { answers: question.id };
			return { to: { kind: "team", goal: team.goal }, ...answers };
		}
		const handles = handlesOf(parts);
		if (!startsTeam || handles.size < 2) return {};
		const key = keyOf(handles);
		if (shown.current !== key) {
			// Typed names become handles only as they are sent. Said now, the next Send means it.
			shown.current = key;
			throw new Error(t("nowATeam", namesOf(handles)));
		}
		return { to: { kind: "start", handles: [...handles.keys()] } };
	};
	return (
		<ComposingContext value={composing}>
			<MessageComposer
				draft={`${channel}/${root}`}
				header={header}
				placeholder={placeholder}
				ref={composer}
				send={async (written, _how, ctx) => {
					const parts = asPlaces(asPeople(written));
					const more = forWhom(parts);
					const key = JSON.stringify([parts, more]);
					await safely(
						key,
						(requestId) => post(parts, ctx, { ...more, requestId }),
						lookup && ((id) => lookup(id, ctx)),
						{ never: t("notSent"), unsure: t("sentUnsure"), earlier: t("earlierSent") },
					);
					setToTeam(true);
					setSent((before) => before + 1);
					onSent();
				}}
				slots={SLOTS}
				where={where}
			/>
		</ComposingContext>
	);
}

/** What a post says beside its words. */
export type More = {
	readonly to?: To | undefined;
	readonly answers?: number | undefined;
	readonly requestId?: string | undefined;
};

/** The handles named, each once: the name of each by its id. */
function handlesOf(written: Written): ReadonlyMap<string, string> {
	const found = new Map<string, string>();
	for (const each of written) {
		if (Predicate.isString(each) || !isHandle(each)) continue;
		const { thing } = each.subject as { readonly thing?: unknown };
		if (Predicate.isString(thing)) found.set(thing, each.label ?? "");
	}
	return found;
}
const keyOf = (handles: ReadonlyMap<string, string>) => [...handles.keys()].toSorted().join(" ");
const LIST = new Intl.ListFormat("en", { type: "conjunction" });
const namesOf = (handles: ReadonlyMap<string, string>) =>
	LIST.format([...handles.values()].map((name) => `@${name}`).toSorted());

/**
 * Where nothing works yet: that a message with two or three handles starts a team, before it is sent. `onShown` is
 * told the handles it names, which are kept once the field is empty.
 */
function StartsTeam({
	inThread,
	onShown,
}: {
	readonly inThread: boolean;
	readonly onShown: (handles: string) => void;
}) {
	const { t } = useMessages(messages);
	// A text, so that the line is drawn anew only as its handles change.
	const named = Composer.useValue<MentionChip, string>((value) => JSON.stringify([...handlesOf(value)]));
	const handles = useMemo(() => new Map(JSON.parse(named) as [string, string][]), [named]);
	useEffect(() => {
		if (handles.size > 1) onShown(keyOf(handles));
	}, [handles, onShown]);
	const says =
		handles.size > 3
			? t("tooManyForTeam")
			: handles.size > 1
				? t(inThread ? "sendToTeamInThread" : "sendToTeam", namesOf(handles))
				: "";
	return says === "" ? null : (
		<p className={styles.reaches} data-starts-team={handles.size} role="status">
			{says}
		</p>
	);
}

/** In a team's thread: whom the message is for, the team unless the writer says otherwise. */
function ToTeam({
	toTeam,
	setToTeam,
	asks,
}: {
	readonly toTeam: boolean;
	readonly setToTeam: (toTeam: boolean) => void;
	/** It waits for an answer. */
	readonly asks: boolean;
}) {
	const { t } = useMessages(messages);
	const names = Composer.useValue<MentionChip, string>((value) => namesOf(handlesOf(value)));
	return (
		<div className={styles.directed}>
			<SegmentedControl.Root
				aria-label={t("sendTo")}
				density="compact"
				onValueChange={([value]) => {
					// The one that is pressed again stays.
					if (value !== undefined) setToTeam(value === "team");
				}}
				value={[toTeam ? "team" : "people"]}
			>
				<SegmentedControl.Item value="team">{t("toTeam")}</SegmentedControl.Item>
				<SegmentedControl.Item value="people">{t("toPeople")}</SegmentedControl.Item>
			</SegmentedControl.Root>
			<p className={styles.reaches} data-to-team={toTeam ? "team" : "people"} role="status">
				{!toTeam
					? t("onlyPeopleRead")
					: asks
						? t("answersTeam")
						: names === ""
							? t("goesToTeam")
							: t("goesToTeamFor", names)}
			</p>
		</div>
	);
}

/** What is written: words, and chips, of which only mentions have a type. */
type Written = readonly (
	| string
	| { readonly kind: string; readonly type?: string; readonly label?: string; readonly subject?: unknown }
)[];

/**
 * In a Global channel, once a handle is there: that the work needs one project to start in, and that everyone reads which.
 * A place where the writer may start none is told before it is sent; the server refuses it all the same.
 */
function StartsIn() {
	const { t } = useMessages(messages);
	const projects = useStartable();
	const says = Composer.useValue<MentionChip, string>((value) => {
		if (!value.some((each) => isHandle(each))) return "";
		const places = new Map<WorkspaceId, string>();
		for (const each of value) {
			const place = Predicate.isString(each) ? undefined : placeOf(each);
			if (place !== undefined && !Predicate.isString(each)) places.set(place, each.label);
		}
		const [only] = places;
		if (only === undefined) return t("globalNeedsProject");
		if (places.size > 1) return t("globalOneProject");
		// Pi Roam's own list has places the writer may only read, too.
		if (projects.kind !== "ready") return "";
		const [place, name] = only;
		return t(projects.rows.some(({ workspace }) => workspace === place) ? "globalStarts" : "globalNotThere", name);
	});
	return says === "" ? null : (
		<p className={styles.reaches} data-starts-in="" role="status">
			{says}
		</p>
	);
}

type ReplyToProps = {
	readonly workspace: WorkspaceId;
	/** The handle of the thread's work, and the name it had. */
	readonly handle: string;
	readonly name: string;
	/** Rises with each reply that was taken: the next one starts with the handle again. */
	readonly sent: number;
	/** Empties the field. */
	readonly clear: () => void;
};

/** `session` is null while the work starts: whoever started it may send there, and nobody else is refused yet. */
function ReplyTo({
	session,
	takes,
	...props
}: ReplyToProps & {
	readonly session: SessionId | null;
	/** Whether the work takes replies as it stands. */
	readonly takes: boolean;
}) {
	if (!takes) return <Reaches {...props} reaches={false} />;
	return session === null ? <Reaches {...props} reaches /> : <ToAgent {...props} session={session} />;
}

const NOTHING = [] as const;

function ToAgent({ session, ...props }: ReplyToProps & { readonly session: SessionId }) {
	const agent = useSessionAgent(session, NOTHING);
	const reaches = agent.kind === "loading" ? undefined : agent.kind === "ready" && agent.held.can.send !== undefined;
	return <Reaches {...props} reaches={reaches} />;
}

function Reaches({
	workspace,
	handle,
	name,
	sent,
	clear,
	reaches,
}: ReplyToProps & {
	/** Whether a reply with the handle gets to the session; undefined: not known yet. */
	readonly reaches: boolean | undefined;
}) {
	const { t } = useMessages(messages);
	const actions = Composer.useActions<MentionChip>();
	useEffect(() => {
		if (reaches === undefined) return;
		const written = actions.getValue();
		// Only a field nobody has written in is touched.
		if (reaches && isBlank(written)) {
			actions.insert([chipOf(workspace, handle, name), " "]);
		} else if (!reaches && !isBlank(written) && isBlank(written.filter((each) => !isHandle(each, handle)))) clear();
	}, [actions, clear, handle, name, reaches, sent, workspace]);
	const named = Composer.useValue<MentionChip, "own" | "other" | "none">((value) => {
		const handles = value.filter((each) => isHandle(each));
		if (handles.length === 0) return "none";
		return handles.every((each) => isHandle(each, handle)) ? "own" : "other";
	});
	const says =
		named === "none"
			? reaches === undefined
				? ""
				: reaches
					? t("replyIsTalk", name)
					: t("replyStays")
			: // Refused as it is sent, with its reason: nothing said here would be true.
				named === "own" && reaches === true
				? t("replyReaches", name)
				: "";
	return (
		<p
			className={styles.reaches}
			data-reply-to={says === "" ? "" : named === "own" ? "session" : "people"}
			role="status"
		>
			{says}
		</p>
	);
}

function chipOf(workspace: WorkspaceId, thing: string, label: string): MentionChip {
	return {
		kind: "mention",
		id: crypto.randomUUID(),
		label,
		type: HandleMention.name,
		subject: { workspace, thing },
	};
}

function isBlank(written: Written): boolean {
	return written.every((each) => Predicate.isString(each) && each.trim() === "");
}

/** Whether `each` names a handle, or the handle `which`. */
function isHandle(each: Written[number], which?: string): boolean {
	if (Predicate.isString(each) || each.type !== HandleMention.name) return false;
	return which === undefined || (each.subject as { readonly thing?: unknown } | undefined)?.thing === which;
}
