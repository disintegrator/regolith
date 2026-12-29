// The plugin's names on the page: its side entry and its commands.
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { CodeIcon, type Command, plugin } from "@earendil-works/pi-roam/v1/web";
import { messages } from "./messages.ts";
import { vscodePlugin } from "./plugin.ts";

/** The VS Code pane of a conversation (none: the view's own). */
export const VsCodePane = plugin(vscodePlugin.name).sidePart<ConversationKey | undefined>("pane");

const searchTerms = [messages.message("searchTerms")];

export const OpenFolder: Command = {
	id: vscodePlugin.id("open-folder"),
	title: messages.message("commandFolder"),
	searchTerms,
	icon: CodeIcon,
};

export const OpenShownFile: Command = {
	id: vscodePlugin.id("open-file"),
	title: messages.message("commandFile"),
	searchTerms,
	icon: CodeIcon,
};

export const OpenOtherFile: Command = {
	id: vscodePlugin.id("open-other"),
	title: messages.message("commandOther"),
	searchTerms,
	icon: CodeIcon,
};

export const OpenChange: Command = {
	id: vscodePlugin.id("open-change"),
	title: messages.message("commandChange"),
	searchTerms,
	icon: CodeIcon,
};

export const ChooseWhere: Command = {
	id: vscodePlugin.id("choose-where"),
	title: messages.message("commandWhere"),
	searchTerms,
	icon: CodeIcon,
};
