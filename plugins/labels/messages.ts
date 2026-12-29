import type { LabelColor, LabelIcon } from "./contract.ts";
import { labelsPlugin } from "./plugin.ts";

export const messages = labelsPlugin.messages({
	en: {
		labels: "Labels",
		labelsMenu: "Labels…",
		labelsFor: (session: string) => `Labels for ${session}`,
		manage: "Manage labels",
		none: "No labels yet. Make one to group your sessions by it.",
		newLabel: "New label",
		editLabel: "Edit label",
		edit: (name: string) => `Edit ${name}`,
		name: "Name",
		namePlaceholder: "Needs review",
		nameTaken: "You already have a label with this name.",
		color: "Color",
		icon: "Icon",
		noIcon: "No icon",
		save: "Save",
		cancel: "Cancel",
		remove: "Delete label",
		removeTitle: (name: string) => `Delete ${name}?`,
		removeText: "It comes off every session that has it. The sessions stay.",
		removeAct: "Delete",
		notConnected: "Not connected to Pi yet. Try again in a moment.",
		spoken: (names: string) => `Labels: ${names}`,
	},
});

// Not in the catalog: each is one word, and typed by what it names.
export const COLOR_NAMES: Readonly<Record<LabelColor, string>> = {
	rose: "Rose",
	coral: "Coral",
	amber: "Amber",
	olive: "Olive",
	green: "Green",
	teal: "Teal",
	sky: "Sky",
	indigo: "Indigo",
	violet: "Violet",
	slate: "Slate",
};

export const ICON_NAMES: Readonly<Record<LabelIcon, string>> = {
	tag: "Tag",
	star: "Star",
	flag: "Flag",
	bookmark: "Bookmark",
	heart: "Heart",
	bug: "Bug",
	bolt: "Bolt",
	build: "Wrench",
	code: "Code",
	terminal: "Terminal",
	draw: "Pencil",
	book: "Book",
	chat: "Chat",
	calendar: "Calendar",
	done: "Done",
	warning: "Warning",
	eye: "Eye",
	key: "Key",
	layers: "Layers",
	sparkle: "Sparkle",
};
