// A channel's message in the transcript of the session it was sent to: its author's words, and a chip back to it. The
// transcript draws the author's name itself.
import { Button, Chip } from "@earendil-works/elanor-react";
import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { ForumIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { entryRenderer, type EntryRendererProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { ChannelLink } from "./channel-link.tsx";
import styles from "./channel.module.css";
import { MessageEntry, type MessageSpot } from "./contract.ts";
import { ThreadPane } from "./contract.web.ts";
import { useWayIn } from "./home.ts";
import { messages } from "./messages.ts";

export function registerMessageEntry(self: FacetSelf): void {
	entryRenderer(self, MessageEntry, MessageInSession);
}

export function MessageInSession({ entry, session }: EntryRendererProps<MessageSpot & { readonly text: string }>) {
	const { t } = useMessages(messages);
	const { text, channel, root, n } = entry.data;
	const way = useWayIn(session, channel);
	const side = useSessionSide();
	return (
		<div className={styles.entry} data-channel-entry={n}>
			<p className={styles.said}>{text}</p>
			{/* Nothing that leads nowhere for who may open the session and not the channel. Its room is kept until that is known. */}
			{way === null ? null : (
				<div className={styles.entryFoot}>
					{way === undefined ? null : (
						<>
							<ChannelLink {...{ channel, spot: { root, n } }} className={styles.chip} workspace={way.workspace}>
								<Chip.Root density="compact" variant="soft">
									<Chip.Icon>
										<ForumIcon />
									</Chip.Icon>
									<Chip.Label>{way.name}</Chip.Label>
								</Chip.Root>
							</ChannelLink>
							{side === undefined ? null : (
								<Button
									data-thread-beside=""
									density="compact"
									hierarchy="tertiary"
									onClick={() => side.open(ThreadPane, { channel, root, n })}
								>
									{t("threadBeside")}
								</Button>
							)}
						</>
					)}
				</div>
			)}
		</div>
	);
}
