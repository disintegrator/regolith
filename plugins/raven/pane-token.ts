import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { plugin } from "@earendil-works/pi-roam/v1/web";
import { ravenPlugin } from "./plugin.ts";

/** The review of a conversation's folder (none: the view's own conversation). */
export const RavenPane = plugin(ravenPlugin.name).sidePart<ConversationKey | undefined>("pane");
