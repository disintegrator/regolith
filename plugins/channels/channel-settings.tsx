// A channel's own part of its Settings: how many of its sessions may work at once.
import {
	ErrorLine,
	PickRow,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { ChannelKind } from "./contract.ts";
import { messages } from "./messages.ts";

export const SETTINGS_READ = ["settings"] as const;

const CAPS = [1, 2, 3, 5, 8, 10, 15, 20, 50];

export function ChannelSettings({ held, readOnly }: ThingSettingsProps<typeof ChannelKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const { cap } = held.data.settings;
	const manage = readOnly ? undefined : held.can.manage;
	// One set by an agent or a script needn't be among those offered.
	const caps = CAPS.includes(cap) ? CAPS : [...CAPS, cap].toSorted((a, b) => a - b);
	return (
		<>
			<RowList>
				<PickRow
					data={{ "data-channel-cap": "" }}
					label={t("howMany")}
					options={caps.map((each) => ({ value: String(each), label: String(each) }))}
					value={String(cap)}
					{...(manage === undefined
						? {}
						: {
								onPick: (next: string) =>
									void action.run((ctx) => manage.configure({ cap: Number(next) }, ctx)),
							})}
				/>
			</RowList>
			<RowNote>{t("howManyNote")}</RowNote>
			<ErrorLine text={action.error} />
		</>
	);
}
