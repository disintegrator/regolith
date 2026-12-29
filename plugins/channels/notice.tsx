// A line of the plugin's own in a thread: that the work failed or was stopped, or that a message didn't reach it.
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import styles from "./answer.module.css";
import type { Message, Notice } from "./contract.ts";
import { useMessageTime } from "./message-time.ts";
import { messages } from "./messages.ts";
import { useWhy } from "./run-card.tsx";

export function NoticeRow({
	notice,
	message,
	shown,
}: {
	readonly notice: Notice;
	readonly message: Message;
	/** The address names it. */
	readonly shown: boolean;
}) {
	const { t } = useMessages(messages);
	const time = useMessageTime()(message.at);
	const words = useNoticeWords(notice);
	return (
		<article
			aria-roledescription={t("notice")}
			aria-label={words}
			className={styles.notice}
			data-message={message.n}
			data-notice-about={notice.about}
			data-shown={shown ? "" : undefined}
		>
			<p>{words}</p>
			<time dateTime={time.dateTime}>{time.label}</time>
		</article>
	);
}

function useNoticeWords(notice: Notice): string {
	const { t } = useMessages(messages);
	const { about, reason } = notice;
	// One that didn't reach the session has the reasons of a start that failed.
	const why = useWhy(about === "undelivered" ? "could-not-start" : about, reason);
	switch (about) {
		case "failed":
			return why === undefined ? t("noticeFailedUnknown") : t("noticeFailed", why);
		case "stopped":
			return t("noticeStopped");
		case "undelivered": {
			const said = t("noticeUndelivered", notice.name);
			// That the session didn't take it says no more than the line itself.
			return why === undefined || reason === "unreachable" ? said : `${said} ${why}`;
		}
	}
}
