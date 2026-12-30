// What a message says: its words, and its mentions as the chips their types draw. Pi Roam's own `MessageMention` draws
// plain words outside a transcript, so the chips are made here from the page's registry of mention types.
import { Chip, Mention } from "@earendil-works/elanor-react";
import { checkValue, type JsonValue } from "@earendil-works/pi-roam/v1";
import type { MentionPart, MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { useLinks, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { type ChipTooltipProps, MentionTypes } from "@earendil-works/pi-roam/v1/web/mentions";
import * as Predicate from "effect/Predicate";
import { cloneElement } from "react";
import styles from "./channel.module.css";

export function Said({ parts, where }: { readonly parts: readonly SendPart[]; readonly where: MentionWhere }) {
	return (
		<p className={styles.said} dir="auto">
			{parts.map((part, at) =>
				// oxlint-disable-next-line react/no-array-index-key -- a message's parts never change their order.
				Predicate.isString(part) ? part : <SaidMention key={at} part={part} where={where} />,
			)}
		</p>
	);
}

function SaidMention({ part, where }: { readonly part: MentionPart; readonly where: MentionWhere }) {
	const entry = useRegistry(MentionTypes)?.get(part.type)?.value;
	const links = useLinks();
	// Stored, so checked again: its type may have changed since, or its plugin be off.
	if (entry === undefined || checkValue(entry.type.subject, part.subject) !== undefined)
		return <Mention>{`@${part.label}`}</Mention>;
	const subject = part.subject as JsonValue;
	const { chip: Own, icon: Icon, open } = entry.page;
	const chip =
		Own === undefined ? (
			<Chip.Root density="compact" variant="soft">
				<Chip.Icon>
					<Icon />
				</Chip.Icon>
				<Chip.Label>
					<span className={styles.unseen}>@</span>
					{part.label}
				</Chip.Label>
			</Chip.Root>
		) : (
			<Own WithTooltip={NoTooltip} label={part.label} place="transcript" subject={subject} where={where} />
		);
	const at = open?.(subject, part.label, where);
	return at?.kind === "target" ? (
		<a className={styles.chip} data-said-mention={part.type} href={links.href(at.target, at.to)}>
			{chip}
		</a>
	) : (
		<span className={styles.chip} data-said-mention={part.type}>
			{chip}
		</span>
	);
}

/** The tooltip belongs to a transcript's list, which isn't here. */
function NoTooltip({ render, children }: ChipTooltipProps) {
	return cloneElement(render, undefined, children);
}
