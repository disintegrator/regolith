// A channel's message in the transcript of the session it was sent to: its author's words, and a chip back to it. The
// transcript draws the author's name itself.
import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { ForumIcon, locatedThing, type Target, useLocate, useMessages } from "@earendil-works/pi-roam/v1/web";
import { mentionType } from "@earendil-works/pi-roam/v1/web/mentions";
import {
	entryRenderer,
	type EntryRendererProps,
	MessageMention as MentionChip,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo } from "react";
import styles from "./channel.module.css";
import { MessageEntry, MessageMention, type MessageSpot } from "./contract.ts";
import { messages } from "./messages.ts";
import { spotRoute } from "./spot-route.ts";

export function registerMessageEntry(self: FacetSelf): void {
	mentionType(self, MessageMention, {
		title: messages.message("fromChannel"),
		icon: ForumIcon,
		// Through the place it is shown in: a guest of this one session has no role where the channel lives.
		open: ({ channel, root, n }, _label, where) => ({
			kind: "target",
			target: { kind: "thing", workspace: where.workspace, thing: channel },
			to: { kind: "app", app: CodingApp, piece: spotRoute.format({ root, n }) },
		}),
		describe: () => messages.message("fromChannel"),
	});
	entryRenderer(self, MessageEntry, MessageInSession);
}

function MessageInSession({ entry, session }: EntryRendererProps<MessageSpot & { readonly text: string }>) {
	const { t } = useMessages(messages);
	const { text, channel, root, n } = entry.data;
	const target = useMemo<Target>(() => ({ kind: "thing", workspace: session, thing: channel }), [session, channel]);
	const located = useLocate(target);
	// Its name as it is now, for who may read it.
	const name = locatedThing(located)?.name || t("channel");
	return (
		<div className={styles.entry} data-channel-entry={n}>
			<p className={styles.said}>{text}</p>
			<MentionChip label={name} subject={{ channel, root, n }} type={MessageMention.name} />
		</div>
	);
}
