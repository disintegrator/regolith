// A channel's own part of its Settings: what its threads get of an answer, and how many of its sessions may work at once.
import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	locatedThing,
	PickRow,
	RowList,
	RowNote,
	type Target,
	type ThingSettingsProps,
	useAction,
	useLocate,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useMemo } from "react";
import type { ChannelKind, Settings } from "./contract.ts";
import { messages } from "./messages.ts";

export const SETTINGS_READ = ["settings"] as const;

const CAPS = [1, 2, 3, 5, 8, 10, 15, 20, 50];

type Answers = Settings["answers"];
/** The names of the ways to post an answer, and what each means to the people in the channel. */
const WAYS = {
	whole: ["answersWhole", "answersWholeNote"],
	folded: ["answersFolded", "answersFoldedNote"],
	link: ["answersLink", "answersLinkNote"],
} as const satisfies Record<Exclude<Answers, "">, unknown>;

export function ChannelSettings({
	held,
	readOnly,
	workspace,
	thing,
}: ThingSettingsProps<typeof ChannelKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const { answers, cap } = held.data.settings;
	const usual = useUsual(workspace, thing);
	const way = answers === "" ? usual : answers;
	const manage = readOnly ? undefined : held.can.manage;
	// One set by an agent or a script needn't be among those offered.
	const caps = CAPS.includes(cap) ? CAPS : [...CAPS, cap].toSorted((a, b) => a - b);
	return (
		<>
			<RowList>
				<PickRow
					data={{ "data-channel-answers": "" }}
					label={t("answers")}
					options={[
						{ value: "", label: t("answersDefault", usual === undefined ? "" : t(WAYS[usual][0])) },
						...(["whole", "folded", "link"] as const).map((each) => ({ value: each, label: t(WAYS[each][0]) })),
					]}
					value={answers}
					{...(manage === undefined
						? {}
						: {
								onPick: (next: Answers) => void action.run((ctx) => manage.configure({ answers: next }, ctx)),
							})}
				/>
			</RowList>
			<RowNote>{way === undefined ? "" : t(WAYS[way][1])}</RowNote>
			<RowNote>{t("answersNote")}</RowNote>
			<RowList>
				<PickRow
					data={{ "data-channel-cap": "" }}
					label={t("howMany")}
					options={caps.map((each) => ({ value: String(each), label: String(each) }))}
					value={String(cap)}
					{...(manage === undefined
						? {}
						: {
								onPick: (next: string) =>
									void action.run((ctx) => manage.configure({ cap: Number(next) }, ctx)),
							})}
				/>
			</RowList>
			<RowNote>{t("howManyNote")}</RowNote>
			<ErrorLine text={action.error} />
		</>
	);
}

/** How a channel posts an answer when nothing is chosen: in Global only the link, for everyone in the Pi reads it. */
function useUsual(workspace: WorkspaceId, thing: ThingId): "folded" | "link" | undefined {
	const target = useMemo<Target>(() => ({ kind: "thing", workspace, thing }), [workspace, thing]);
	const at = useLocate(target);
	if (at.kind !== "ready") return undefined;
	const home = locatedThing(at)?.from ?? workspace;
	return at.path[0]?.workspace === home ? "link" : "folded";
}
