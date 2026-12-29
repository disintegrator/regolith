// A channel's settings as they are kept.
import { int, obj, str } from "@earendil-works/pi-roam/v1";
import { ChannelKind } from "./contract.ts";
import { channelsPlugin } from "./plugin.ts";

export const SettingsOf = channelsPlugin.thingValue(ChannelKind, "settings", {
	version: 1,
	schema: obj({
		/** How an answer is posted: `whole`, `folded`, `link`, or "" for the default of the channel's place. */
		answers: str(),
		/** How many runs may go at once. */
		cap: int(),
	}),
	empty: { answers: "", cap: 5 },
});
