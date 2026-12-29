// A new channel's own part of the add sheet: its name. Without a make form Pi Roam asks nothing: it makes the channel at
// once, called "Channel", and the sheet a person has just opened is gone before they can write.
import { InputRow, type MakeProps, RowList, useMakeState, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import styles from "./handle.module.css";
import { messages } from "./messages.ts";

export function ChannelMake({ onState, blocked }: MakeProps<Record<string, never>>) {
	const { t } = useMessages(messages);
	const [name, setName] = useState("");
	// Nothing is held back without one: the name can be written in the sheet's title too, which says it as it is.
	useMakeState(onState, () => ({ kind: "ready", input: {}, name: name.trim() }), [name]);
	return (
		<div className={styles.form} inert={blocked}>
			<RowList>
				<InputRow
					autoFocus
					data={{ "data-channel-name": "" }}
					label={t("channelName")}
					onChange={setName}
					value={name}
				/>
			</RowList>
		</div>
	);
}
