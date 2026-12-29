// What the page parts of this plugin share.
import { plugin } from "@earendil-works/pi-roam/v1/web";
import { channelsPlugin } from "./plugin.ts";
import type { PaneSpot } from "./spot-route.ts";

/** One thread beside a session: only a message's button in the transcript opens it. */
export const ThreadPane = plugin(channelsPlugin.name).sidePart<PaneSpot>("thread");
