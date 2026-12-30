// A new channel's own part of the add sheet: its name. Without a make form Pi Roam asks nothing: it makes the channel at
// once, called "Channel", and the sheet a person has just opened is gone before they can write.
import { InputRow, type MakeProps, RowList, useMakeState, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type KeyboardEvent, useState } from "react";
import styles from "./handle.module.css";
import { messages } from "./messages.ts";

export function ChannelMake({ onState, blocked }: MakeProps<Record<string, never>>) {
	const { t } = useMessages(messages);
	const [name, setName] = useState("");
	// Nothing is held back without one: the name can be written in the sheet's title too, which says it as it is.
	useMakeState(onState, () => ({ kind: "ready", input: {}, name: name.trim() }), [name]);
	return (
		<div className={styles.form} inert={blocked} onKeyDown={makeOnEnter}>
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

/**
 * Enter in the name makes the channel. The sheet hands a form no way to do that, so this presses its Make button, which
 * does nothing while it is disabled. Were the button's mark to change, Enter would do nothing.
 */
function makeOnEnter(event: KeyboardEvent<HTMLElement>): void {
	// An Enter that ends a word being composed (Japanese, Chinese) belongs to the word.
	if (event.key !== "Enter" || event.repeat || event.nativeEvent.isComposing) return;
	event.preventDefault();
	event.currentTarget
		.closest("[data-things-make-step]")
		?.querySelector<HTMLButtonElement>("[data-things-make-go]")
		?.click();
}
