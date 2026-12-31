// The location follows the conversation. A move discards the old checkout, even while its read is in flight.
import { CopyButton, Button } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	FolderIcon,
	KeyboardArrowDownIcon,
	PickerShell,
	type PlainAccess,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { composerPart, type ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Bearing, type Where, type Snapshot, type Pull } from "./contract.ts";
import { bearingPlugin } from "./plugin.ts";
import { messages } from "./messages.ts";
import styles from "./bearing.module.css";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	composerPart(self, { slot: "below", part: bearingPlugin.id("location"), component: Location });
});

function Location({ where: { session, conversation } }: ComposerButtonProps) {
	return session === undefined ? null : <Located session={session} conversation={conversation} />;
}

function Located({
	session,
	conversation,
}: {
	session: Where["session"];
	conversation: Where["conversation"] | undefined;
}) {
	const at = useConversationLocation(session, conversation);
	if (at.kind !== "ready" || !at.chosen) return null;
	const where = { session, conversation: at.key, ...at.chosen };
	return <Checkout key={JSON.stringify(where)} where={where} />;
}
const NO_READ = [] as const;

function Checkout({ where }: { where: Where }) {
	const machines = useMachines(where.session);
	const machine =
		machines.kind === "ready" ? machines.rows.find((row) => row.machine === where.machine)?.name : undefined;
	const hold = useHeld(Bearing, where, NO_READ);
	const props = { folder: where.folder, machine: machine ?? "" };
	return hold.kind === "ready" ? (
		<Live {...props} remote={hold.held.plain} />
	) : (
		<Bar {...props} failed={hold.kind !== "loading"} />
	);
}
type Place = { folder: string; machine: string };

function Live({ remote, ...place }: Place & { remote: PlainAccess<typeof Bearing> }) {
	const { pending, overlap } = useAction(remote);
	const [snapshot, setSnapshot] = useState<Reading>();
	const [failed, setFailed] = useState(false);
	const refresh = async (force = false) => {
		if (pending) return;
		const result = await overlap((ctx) => remote.read(force ? { force: true } : {}, ctx));
		setFailed(result.kind === "failed");
		if (result.kind === "done") setSnapshot({ ...result.value, checkedAt: Date.now() - result.value.ageMs });
	};
	const tick = useEffectEvent(() => {
		if (!document.hidden) void refresh();
	});
	useEffect(() => {
		const first = window.setTimeout(tick, 0);
		const timer = window.setInterval(tick, 7000);
		document.addEventListener("visibilitychange", tick);
		return () => {
			window.clearTimeout(first);
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", tick);
		};
	}, []);
	return <Bar {...place} snapshot={snapshot} failed={failed} pending={pending} refresh={() => void refresh(true)} />;
}

type Reading = Snapshot & { checkedAt: number };

// PickerShell mounts its contents once per opening, both in the desktop popover and on phones.
function RefreshOnOpen({ checkedAt, refresh }: { checkedAt: number | undefined; refresh: (() => void) | undefined }) {
	const opened = useRef(false);
	useEffect(() => {
		if (opened.current) return;
		opened.current = true;
		if (checkedAt === undefined || Date.now() - checkedAt >= 60_000) refresh?.();
	}, [checkedAt, refresh]);
	return null;
}

function name(path: string) {
	return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}
export function Bar({
	folder,
	machine,
	snapshot: s,
	failed,
	pending,
	refresh,
}: Place & { snapshot?: Reading | undefined; failed?: boolean; pending?: boolean; refresh?: () => void }) {
	const { t } = useMessages(messages);
	const linked = s?.root && s.main && s.root !== s.main;
	const branch = s?.branch || (s?.revision ? t("detached", s.revision.slice(0, 8)) : "");
	const warning = failed ? t("failed") : s?.unavailable ? t("unavailable") : "";
	return (
		<div className={styles.bar} data-bearing="">
			<PickerShell
				title={t("location")}
				trigger={
					<button type="button" className={styles.location} data-bearing-location="" title={folder}>
						<FolderIcon aria-hidden />
						<span>{name(linked && folder === s.root ? s.main : folder)}</span>
						{branch && (
							<span data-bearing-branch="" className={styles.branch}>
								{branch}
							</span>
						)}
						{s?.root && s.main ? (
							<span className={linked ? styles.linked : undefined}>
								{linked ? `${t("linked")}: ${name(s.root)}` : t("main")}
							</span>
						) : null}
						{warning && (
							<strong title={warning} aria-label={warning}>
								!
							</strong>
						)}
					</button>
				}
			>
				{() => (
					<div className={styles.details}>
						<RefreshOnOpen checkedAt={s?.checkedAt} refresh={refresh} />
						<Field label={t("machine")} value={machine} />
						<Field label={t("folder")} value={folder} copy />
						{s?.repository ? (
							<Field label={t("repository")} value={s.repository} href={`https://github.com/${s.repository}`} />
						) : null}
						{linked && <Field label={t("linked")} value={s.root} copy />}
						<Field label={t("main")} value={s?.main} copy />
						<Field label={t("branch")} value={s?.branch} copy />
						<Field label={t("revision")} value={s?.revision} copy />
						{warning && <span>{warning}</span>}
						{refresh && (
							<Button hierarchy="tertiary" pending={pending} onClick={refresh}>
								{t("refresh")}
							</Button>
						)}
					</div>
				)}
			</PickerShell>
			{s && <Pulls snapshot={s} />}
		</div>
	);
}

function Field({
	label,
	value,
	copy,
	href,
}: {
	label: string;
	value: string | undefined;
	copy?: boolean;
	href?: string;
}) {
	const { t } = useMessages(messages);
	if (!value) return null;
	return (
		<div className={styles.field}>
			<div>
				<small>{label}</small>
				{href ? (
					<a href={href} target="_blank" rel="noreferrer">
						{value}
					</a>
				) : (
					value
				)}
			</div>
			{copy && <CopyButton aria-label={t("copy", label)} copiedLabel={t("copied")} value={value} />}
		</div>
	);
}

function Pulls({ snapshot: { pulls, stack } }: { snapshot: Snapshot }) {
	const { t } = useMessages(messages);
	const [first] = pulls;
	if (!first) return null;
	if (pulls.length === 1)
		return (
			<a className={styles.single} href={first.url} target="_blank" rel="noreferrer" title={first.title}>
				#{name(first.url)} ↗
			</a>
		);
	return (
		<PickerShell
			title={t("pulls")}
			align="end"
			trigger={
				<button type="button" className={styles.count}>
					{t("count", pulls.length)}
					<KeyboardArrowDownIcon aria-hidden />
				</button>
			}
		>
			{() => (
				<div className={styles.details}>
					<Group title={t(stack ? "stack" : "active")} rows={pulls.filter((p) => p.active)} />
					<Group title={t("history")} rows={pulls.filter((p) => !p.active)} />
				</div>
			)}
		</PickerShell>
	);
}

function Group({ title, rows }: { title: string; rows: Pull[] }) {
	const { t } = useMessages(messages);
	if (!rows.length) return null;
	return (
		<section>
			<small>{title}</small>
			{rows.map(({ url, title: subject, state, branch, current }) => (
				<a key={url} className={styles.pull} href={url} target="_blank" rel="noreferrer" aria-current={current}>
					<span>
						#{name(url)} {subject || branch}
						{current && <strong> · {t("current")}</strong>}
					</span>
					<small>
						{state === "OPEN" ||
						state === "CLOSED" ||
						state === "MERGED" ||
						state === "DRAFT" ||
						state === "QUEUED"
							? t(state)
							: state}
					</small>
				</a>
			))}
		</section>
	);
}
