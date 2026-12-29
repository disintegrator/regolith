// A label's icons and its mark: its icon in its colour, or a dot without one. The first six are drawn here (Google's
// Material Icons, Apache-2.0): Pi Roam's own set, which has the rest, lacks them.
import {
	AutoAwesomeIcon,
	BoltIcon,
	BuildIcon,
	CalendarMonthIcon,
	ChatBubbleIcon,
	CodeIcon,
	DrawIcon,
	KeyIcon,
	LayersIcon,
	MenuBookIcon,
	TaskAltIcon,
	TerminalIcon,
	VisibilityIcon,
	WarningIcon,
} from "@earendil-works/pi-roam/v1/web";
import type { ComponentType } from "react";
import type { Label, LabelColor, LabelIcon } from "./contract.ts";
import styles from "./labels.module.css";

function drawn(path: string): ComponentType {
	return function DrawnIcon() {
		return (
			<svg aria-hidden="true" fill="currentColor" height="1em" viewBox="0 0 24 24" width="1em">
				<path d={path} />
			</svg>
		);
	};
}

export const TagIcon = drawn(
	"M17.63 5.84C17.27 5.33 16.67 5 16 5L5 5.01C3.9 5.01 3 5.9 3 7v10c0 1.1.9 1.99 2 1.99L16 19c.67 0 1.27-.33 1.63-.84L22 12l-4.37-6.16z",
);

export const LABEL_ICONS: Readonly<Record<LabelIcon, ComponentType>> = {
	tag: TagIcon,
	star: drawn("M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"),
	flag: drawn("M14.4 6L14 4H5v17h2v-7h5.6l.4 2h7V6z"),
	bookmark: drawn("M17 3H7c-1.1 0-1.99.9-1.99 2L5 21l7-3 7 3V5c0-1.1-.9-2-2-2z"),
	heart: drawn(
		"M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z",
	),
	bug: drawn(
		"M20 8h-2.81c-.45-.78-1.07-1.45-1.82-1.96L17 4.41 15.59 3l-2.17 2.17C12.96 5.06 12.49 5 12 5s-.96.06-1.41.17L8.41 3 7 4.41l1.62 1.63C7.88 6.55 7.26 7.22 6.81 8H4v2h2.09c-.05.33-.09.66-.09 1v1H4v2h2v1c0 .34.04.67.09 1H4v2h2.81c1.04 1.79 2.97 3 5.19 3s4.15-1.21 5.19-3H20v-2h-2.09c.05-.33.09-.66.09-1v-1h2v-2h-2v-1c0-.34-.04-.67-.09-1H20V8zm-6 8h-4v-2h4v2zm0-4h-4v-2h4v2z",
	),
	bolt: BoltIcon,
	build: BuildIcon,
	code: CodeIcon,
	terminal: TerminalIcon,
	draw: DrawIcon,
	book: MenuBookIcon,
	chat: ChatBubbleIcon,
	calendar: CalendarMonthIcon,
	done: TaskAltIcon,
	warning: WarningIcon,
	eye: VisibilityIcon,
	key: KeyIcon,
	layers: LayersIcon,
	sparkle: AutoAwesomeIcon,
};

/** A label's icon in its colour, or a dot of it. */
export function LabelMark({ color, icon }: Pick<Label, "color" | "icon">) {
	const Icon = icon === null ? undefined : LABEL_ICONS[icon];
	return (
		<span aria-hidden="true" className={styles.mark} data-label-color={color}>
			{Icon === undefined ? <span className={styles.dot} /> : <Icon />}
		</span>
	);
}

const marks = new Map<string, ComponentType>();

/** `LabelMark` as a component without props, which a row's `Icon` takes: one per look, so a row keeps its icon. */
export function markOf(color: LabelColor, icon: LabelIcon | null): ComponentType {
	const key = `${color}/${icon}`;
	let mark = marks.get(key);
	if (mark === undefined) {
		mark = () => <LabelMark color={color} icon={icon} />;
		marks.set(key, mark);
	}
	return mark;
}
