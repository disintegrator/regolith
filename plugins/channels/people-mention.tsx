// The people a channel's composer offers after `@` beside Pi Roam's own list, which has only those with a role of their
// own at the place: people there through a group, and people with a role on the channel alone.
//
// A page has one registry of mention types and every composer offers them all, so this one is quiet unless a channel's
// composer is around it. What it inserts is sent as Pi Roam's own mention of a person (`asPeople`), so nothing stored
// knows of it.
import { type FacetSelf, Group, obj, PersonId, type ShareRow, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { defineMentionType, mentionPart, PartyMention, rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { PersonIcon, useHeldEach, usePeople } from "@earendil-works/pi-roam/v1/web";
import { mentionType, type SourceProps } from "@earendil-works/pi-roam/v1/web/mentions";
import * as Predicate from "effect/Predicate";
import { createContext, useContext, useEffect, useMemo } from "react";
import type { ChannelId } from "./contract.ts";
import { messages } from "./messages.ts";
import { channelsPlugin } from "./plugin.ts";

const Subject = obj({ person: PersonId });
type Subject = { person: PersonId };
const PersonMention = defineMentionType(channelsPlugin.id("person"), Subject);

/** The channel whose composer is around a mention source, and where it is seen from. */
export type Composing = { readonly workspace: WorkspaceId; readonly channel: ChannelId };
export const ComposingContext = createContext<Composing | undefined>(undefined);

export function registerPeople(self: FacetSelf): void {
	mentionType(self, PersonMention, {
		title: messages.message("alsoHere"),
		icon: PersonIcon,
		source: PeopleSource,
		describe: () => messages.message("person"),
	});
}

/** The parts of a message with each person named here as Pi Roam names a person. */
export function asPeople(parts: readonly SendPart[]): SendPart[] {
	return parts.map((part) =>
		Predicate.isString(part) || part.type !== PersonMention.name
			? part
			: mentionPart(PartyMention, { kind: "person", person: (part.subject as Subject).person }, part.label),
	);
}

function PeopleSource(props: SourceProps<Subject>) {
	const composing = useContext(ComposingContext);
	const { query, report, base } = props;
	const quiet = composing === undefined || !base;
	useEffect(() => {
		if (quiet) report({ query, items: [], done: true });
	}, [quiet, query, report]);
	return quiet ? null : <MissedPeople {...props} composing={composing} />;
}

const MEMBERS = ["members"] as const;
const NO_ROWS: readonly ShareRow[] = [];

function MissedPeople({ query, report, composing }: SourceProps<Subject> & { readonly composing: Composing }) {
	const here = usePeople(composing.workspace);
	const all = usePeople(composing.workspace, { thing: composing.channel });
	const rows = all.kind === "ready" ? all.rows : NO_ROWS;
	// Share lists a group as itself. Its members are its own list, for a reader who may see them.
	const groups = useMemo(
		() => rows.flatMap(({ party }) => (party.kind === "group" ? [{ group: party.group }] : [])),
		[rows],
	);
	const held = useHeldEach(Group, groups, MEMBERS);
	const missed = useMemo(() => {
		const found = new Map<PersonId, string>();
		for (const { party, name } of rows) if (party.kind === "person") found.set(party.person, name);
		for (const group of held)
			if (group.kind === "ready")
				for (const { person, name } of group.held.data.members.rows) found.set(person, name);
		for (const { party } of here.kind === "ready" ? here.rows : NO_ROWS)
			if (party.kind === "person") found.delete(party.person);
		return found;
	}, [rows, held, here]);
	const done = here.kind !== "loading" && all.kind !== "loading" && held.every(({ kind }) => kind !== "loading");
	useEffect(() => {
		const items = done
			? [...missed].flatMap(([person, name]) => {
					const score = rankLabel(query, name);
					return score > 0 ? [{ key: person, subject: { person }, label: name, score }] : [];
				})
			: [];
		report({ query, items, done });
	}, [done, missed, query, report]);
	return null;
}
