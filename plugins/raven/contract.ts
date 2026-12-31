// The agents' Raven tools and their switches (`regolith.raven.tools`). Data only: every facet imports it.
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { ravenPlugin } from "./plugin.ts";

/** One switch per tool, each the last part of its name (`regolith__raven__tools__open_review` is `open_review`). */
export const RAVEN_SWITCHES = [
	"open_review",
	"describe_review",
	"add_inquiry",
	"remove_inquiry",
	"order_inquiries",
	"focus_review",
	"configure_review",
	"reply_to_comments",
	"reply_to_followups",
	"check_diagram",
] as const;

export const RavenTools = ravenPlugin.thing("tools", { ...toolSwitches(RAVEN_SWITCHES, "Raven"), version: 2 });
