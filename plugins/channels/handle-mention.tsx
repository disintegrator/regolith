// The handles a channel's composer offers after `@`: those of its place and of the places above it. Their mention is
// Pi Roam's own of a thing, but not its source of them, which offers them in every composer.
import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { rankLabel, type ThingSubject } from "@earendil-works/pi-roam/v1/mentions";
import { SmartToyIcon, type Target, useLocate, useNames, useThings } from "@earendil-works/pi-roam/v1/web";
import { mentionType, type SourceProps } from "@earendil-works/pi-roam/v1/web/mentions";
import { useContext, useEffect, useMemo } from "react";
import { HandleKind, HandleMention } from "./contract.ts";
import { messages } from "./messages.ts";
import { useHome } from "./home.ts";
import { type Composing, ComposingContext } from "./people-mention.tsx";

export function registerHandles(self: FacetSelf): void {
	mentionType(self, HandleMention, {
		title: messages.message("handles"),
		icon: SmartToyIcon,
		source: HandleSource,
		open: ({ workspace, thing }) => ({ kind: "target", target: { kind: "thing", workspace, thing } }),
		describe: () => messages.message("handle"),
	});
}

function HandleSource(props: SourceProps<ThingSubject>) {
	const composing = useContext(ComposingContext);
	const { query, report, base } = props;
	const quiet = composing === undefined || !base;
	useEffect(() => {
		if (quiet) report({ query, items: [], done: true });
	}, [quiet, query, report]);
	return quiet ? null : <HandlesHere {...props} composing={composing} />;
}

function HandlesHere({ query, report, composing }: SourceProps<ThingSubject> & { readonly composing: Composing }) {
	const { workspace } = composing;
	const handles = useThings(workspace, { kind: HandleKind });
	// A Global channel is seen from every project, and takes only the handles that live where it does.
	const home = useHome(workspace, composing.channel);
	const only = home?.isGlobal === true ? home.workspace : undefined;
	const target = useMemo<Target>(() => ({ kind: "workspace", workspace }), [workspace]);
	const place = useLocate(target);
	const names = useNames();
	useEffect(() => {
		if (handles.kind === "loading") return report({ query, items: [], done: false });
		if (handles.kind !== "ready") {
			const failed = handles.kind === "failed" ? { error: handles.error } : {};
			return report({ query, items: [], done: true, ...failed });
		}
		const path = place.kind === "ready" ? place.path : [];
		const items = handles.rows.flatMap((row) => {
			const score = rankLabel(query, row.name);
			if (only !== undefined && (row.from ?? workspace) !== only) return [];
			if (score <= 0 || !row.letIn || row.hidden || row.name === "") return [];
			const from = path.find((above) => above.workspace === row.from);
			return [
				{
					key: row.thing,
					subject: { workspace, thing: row.thing },
					label: row.name,
					...(from === undefined ? {} : { hint: names.place(from.kind, from.name) }),
					// The nearest first among those that match alike, by less than any two scores differ.
					score: score + row.level / 1000,
				},
			];
		});
		report({ query, items, done: true });
	}, [handles, names, only, place, query, report, workspace]);
	return null;
}
