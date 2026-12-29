// When a message was written, in the reader's words.
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useMemo } from "react";
import { messages } from "./messages.ts";

const DAY_MS = 86_400_000;

/** Formats a time: the hour today, the day too before that, the year too in another one. */
export function useMessageTime(): (at: number) => { readonly label: string; readonly dateTime: string } {
	const { t } = useMessages(messages);
	return useMemo(
		() => (at) => {
			const date = new Date(at);
			const now = new Date();
			const days = Math.round((dayStart(now) - dayStart(date)) / DAY_MS);
			const label =
				days <= 0
					? t("sentToday", at)
					: days === 1
						? t("sentYesterday", at)
						: days < 7
							? t("sentThisWeek", at)
							: t(date.getFullYear() === now.getFullYear() ? "sentThisYear" : "sentBefore", at);
			return { label, dateTime: date.toISOString() };
		},
		[t],
	);
}

function dayStart(date: Date): number {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function msUntil(at: number): number {
	return at - Date.now();
}
