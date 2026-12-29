// A channel's thread beside a session: the same thread as in the channel, seen through the session, so that a guest of
// the session alone has it too. What is read here isn't seen in the channel.
import type { FacetSelf, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ForumIcon, NotAvailable, useMessages, useThing } from "@earendil-works/pi-roam/v1/web";
import { SessionParts, sidePart, type SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { ChannelLink } from "./channel-link.tsx";
import styles from "./channel.module.css";
import { ChannelKind } from "./contract.ts";
import { ThreadPane } from "./contract.web.ts";
import { Failed, Line } from "./conversation.tsx";
import { useWayIn } from "./home.ts";
import { messages } from "./messages.ts";
import { OpenThread } from "./open-thread.tsx";
import { type PaneSpot, paneRoute, type Spot } from "./spot-route.ts";

export function registerThreadPane(self: FacetSelf): void {
	self.contribute(SessionParts, [
		sidePart({
			token: ThreadPane,
			title: messages.message("thread"),
			icon: ForumIcon,
			component: ThreadBeside,
			route: paneRoute,
			// It shows the thread it is opened at, and there is none to begin with.
			opens: "open",
		}),
	]);
}

function ThreadBeside({ session, route }: SidePartProps<PaneSpot>) {
	return route.value === undefined ? <NotAvailable /> : <HeldThread session={session} spot={route.value} />;
}

const NOTHING = [] as const;

function HeldThread({ session, spot }: { readonly session: WorkspaceId; readonly spot: NonNullable<PaneSpot> }) {
	const { t } = useMessages(messages);
	const { channel } = spot;
	const channelHeld = useThing(ChannelKind, session, channel, NOTHING);
	const way = useWayIn(session, channel);
	// A thread that a press began is another session's: the reader stays in this one, and is shown the way.
	const [began, setBegan] = useState<NonNullable<Spot>>();
	switch (channelHeld.kind) {
		case "loading":
			return <Line>{t("loading")}</Line>;
		case "unavailable":
			return <NotAvailable />;
		case "failed":
			return <Failed error={channelHeld.error} />;
		case "ready":
			return (
				<OpenThread
					beside
					go={setBegan}
					head={
						way && (
							<nav aria-label={t("channel")} className={styles.paneHead}>
								<ChannelLink {...{ channel, spot }} className={styles.toChannel} workspace={way.workspace}>
									<ForumIcon aria-hidden />
									{t("openNamedChannel", way.name)}
								</ChannelLink>
								{began === undefined ? null : (
									<ChannelLink
										{...{ channel, spot: began }}
										className={styles.toChannel}
										workspace={way.workspace}
									>
										{t("openNewThread")}
									</ChannelLink>
								)}
							</nav>
						)
					}
					held={channelHeld.held}
					key={spot.root}
					spot={spot}
					thing={channel}
					workspace={session}
				/>
			);
	}
}
