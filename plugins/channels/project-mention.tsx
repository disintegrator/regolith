// The projects a Global channel's composer offers after `@`: those the writer may start work in. Pi Roam's own list looks
// from the place the channel is seen from, and leaves that place out. What is inserted is sent as Pi Roam's own mention of
// a place (`asPlaces`), so nothing stored knows of this one.
import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	defineMentionType,
	mentionPart,
	rankLabel,
	WorkspaceMention,
	WorkspaceSubject,
} from "@earendil-works/pi-roam/v1/mentions";
import { type SendPart, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { FolderIcon, useRolePlaces } from "@earendil-works/pi-roam/v1/web";
import { mentionType, type SourceProps } from "@earendil-works/pi-roam/v1/web/mentions";
import * as Predicate from "effect/Predicate";
import { useContext, useEffect, useMemo } from "react";
import { useHome } from "./home.ts";
import { messages } from "./messages.ts";
import { type Composing, ComposingContext } from "./people-mention.tsx";
import { channelsPlugin } from "./plugin.ts";

const ProjectMention = defineMentionType(channelsPlugin.id("project"), WorkspaceSubject);

export function registerProjects(self: FacetSelf): void {
	mentionType(self, ProjectMention, {
		title: messages.message("projects"),
		icon: FolderIcon,
		source: ProjectSource,
		describe: () => messages.message("project"),
	});
}

/** The parts of a message with each project named here as Pi Roam names a place. */
export function asPlaces(parts: readonly SendPart[]): SendPart[] {
	return parts.map((part) =>
		Predicate.isString(part) || part.type !== ProjectMention.name
			? part
			: mentionPart(WorkspaceMention, part.subject as WorkspaceSubject, part.label),
	);
}

/** The place a chip of the composer names, by Pi Roam's list or by this one. */
export function placeOf(chip: { readonly type?: string; readonly subject?: unknown }): WorkspaceId | undefined {
	return chip.type === WorkspaceMention.name || chip.type === ProjectMention.name
		? (chip.subject as WorkspaceSubject).workspace
		: undefined;
}

function ProjectSource(props: SourceProps<WorkspaceSubject>) {
	const composing = useContext(ComposingContext);
	return composing === undefined || !props.base ? (
		<Nothing {...props} />
	) : (
		<InGlobal {...props} composing={composing} />
	);
}

function InGlobal(props: SourceProps<WorkspaceSubject> & { readonly composing: Composing }) {
	const { workspace, channel } = props.composing;
	return useHome(workspace, channel)?.isGlobal === true ? <Projects {...props} /> : <Nothing {...props} />;
}

function Nothing({ query, report }: Pick<SourceProps<WorkspaceSubject>, "query" | "report">) {
	useEffect(() => report({ query, items: [], done: true }), [query, report]);
	return null;
}

const STARTABLE = { containers: true, makes: SessionWorkspace } as const;

/** The projects the reader may start work in, anywhere in the Pi. */
export function useStartable() {
	const places = useRolePlaces(PI_WORKSPACE, STARTABLE);
	return useMemo(
		() =>
			places.kind === "ready"
				? { kind: "ready" as const, rows: places.rows.filter(({ kind }) => kind === Project.name) }
				: places,
		[places],
	);
}

function Projects({ query, report }: SourceProps<WorkspaceSubject>) {
	const projects = useStartable();
	useEffect(() => {
		if (projects.kind === "loading") return report({ query, items: [], done: false });
		if (projects.kind !== "ready") {
			const failed = projects.kind === "failed" ? { error: projects.error } : {};
			return report({ query, items: [], done: true, ...failed });
		}
		const items = projects.rows.flatMap(({ workspace, name }) => {
			const score = rankLabel(query, name);
			return score > 0 ? [{ key: workspace, subject: { workspace }, label: name, score }] : [];
		});
		report({ query, items, done: true });
	}, [projects, query, report]);
	return null;
}
