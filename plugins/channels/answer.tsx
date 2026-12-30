// A session's answer in the thread it works for: Markdown, whole or its first paragraph with the rest a press away, and
// the way to where it was said. Posted as a link alone it has no words, and says where they are.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useComponent, useLinks, useMessages, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { TranscriptEntryLink, type TranscriptEntryLinkProps } from "@earendil-works/pi-roam/v1/web/transcript";
import * as Predicate from "effect/Predicate";
import styles from "./answer.module.css";
import type { AnswerSpot, Message } from "./contract.ts";
import { FoldingText } from "./folding-text.tsx";
import { messages } from "./messages.ts";
import { QuietLink } from "./quiet-link.tsx";

export function Answer({ message }: { readonly message: Message }) {
	const { t } = useMessages(messages);
	const { answer, audience, cut } = message;
	const text = message.parts.filter(Predicate.isString).join("");
	const alone = text === "";
	const toSession = answer === null ? null : <ToSession answer={answer} needed={alone || cut} />;
	return (
		<div className={styles.answer} data-answer={alone ? "link" : audience === "details" ? "folded" : "whole"}>
			{alone ? (
				<>
					<p className={styles.note}>{t("answerInSession")}</p>
					<div className={styles.foot}>{toSession}</div>
				</>
			) : (
				<FoldingText
					end={cut ? <p className={styles.note}>{t("answerCut")}</p> : null}
					foot={toSession}
					folds={audience === "details"}
					text={text}
				/>
			)}
		</div>
	);
}

/** What an agent posted by itself, and the way to its session: two of one handle look alike otherwise. */
export function Post({ message, session }: { readonly message: Message; readonly session: SessionId }) {
	return (
		<div className={styles.answer} data-post={message.audience}>
			<FoldingText
				end={null}
				foot={<ToPoster session={session} />}
				folds={message.audience === "details"}
				text={message.parts.filter(Predicate.isString).join("")}
			/>
		</div>
	);
}

function ToPoster({ session }: { readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const held = useWorkspace(session, NOTHING);
	if (held.kind !== "ready") return null;
	return (
		<QuietLink
			data-post-link=""
			href={links.href({ kind: "workspace", workspace: session }, { kind: "app", app: CodingApp })}
		>
			{t("openItsSession")}
		</QuietLink>
	);
}

const NOTHING = [] as const;

/** To the answer where it was given, for whoever may open the session; `needed`: the others are told they can't. */
function ToSession({ answer, needed }: { readonly answer: AnswerSpot; readonly needed: boolean }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { session, conversation, entry } = answer;
	const held = useWorkspace(session, NOTHING);
	const toEntry = useComponent(TranscriptEntryLink) !== undefined;
	if (held.kind === "unavailable") return needed ? <p className={styles.note}>{t("sessionUnavailable")}</p> : null;
	if (held.kind !== "ready") return null;
	const link = (href: string) => (
		<QuietLink data-answer-link="" href={href}>
			{t("openAnswer")}
		</QuietLink>
	);
	if (!toEntry) return link(links.href({ kind: "workspace", workspace: session }, { kind: "app", app: CodingApp }));
	return (
		<TranscriptEntryLink
			conversation={conversation}
			entry={entry as TranscriptEntryLinkProps["entry"]}
			session={session}
		>
			{link}
		</TranscriptEntryLink>
	);
}
