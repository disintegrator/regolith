// The VS Code pane, a view of a session's area: where VS Code opens the conversation's folder, and the files changed
// there, each opening at its first changed line. It is where a changed file opens from, since Pi's own Changes pane
// takes no action of a plugin's.
import { SegmentedControl, Text } from "@earendil-works/elanor-react";
import { checkValue, type SessionId } from "@earendil-works/pi-roam/v1";
import { ConversationKey, type Location } from "@earendil-works/pi-roam/v1/harness";
import {
	ActionRow,
	ChoiceRow,
	ErrorLine,
	FolderIcon,
	FolderOpenIcon,
	RefreshIcon,
	type RouteShape,
	RowHeading,
	RowList,
	RowNote,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useRef, useState } from "react";
import { type Changes, openedChange, readChanges, type Scope, type SomeChanges, unfold } from "./changes.ts";
import { type Place, useReview } from "./desk.ts";
import { messages } from "./messages.ts";
import { type Opener, useOpener, useTargetWords } from "./use-opener.tsx";
import { useWork } from "./use-work.ts";
import styles from "./vscode.module.css";

/** The pane's piece of the address: a conversation, or none for the view's own. */
export const paneRoute: RouteShape<ConversationKey | undefined> = {
	parse: ([conversation, ...inner]) => {
		if (conversation === undefined) return { value: undefined, inner: [] };
		return checkValue(ConversationKey, conversation) === undefined
			? { value: conversation as ConversationKey, inner }
			: undefined;
	},
	format: (conversation) => (conversation === undefined ? [] : [conversation]),
};

export function VsCodePaneView({ session, conversation, route }: SidePartProps<ConversationKey | undefined>) {
	const { t } = useMessages(messages);
	const { location, place } = useWork(session, route.value ?? conversation);
	const opener = useOpener(session);
	const words = useTargetWords();
	if (location === null) return <Text>{t("nowhere")}</Text>;
	if (location === undefined || place === undefined) return null;
	return (
		<div className={styles.pane} data-vscode-pane="">
			<RowList>
				<ValueRow
					data={{ "data-vscode-choose": "" }}
					description={`${location.folder}, ${words(place)}`}
					label={t("opens")}
					onChoose={() => opener.choose(place)}
				/>
				<ActionRow
					Icon={FolderOpenIcon}
					data={{ "data-vscode-open": "folder" }}
					label={t("openFolder")}
					onChoose={() => opener.open(place, { kind: "folder", path: location.folder })}
				/>
			</RowList>
			<ErrorLine text={opener.error} />
			<ChangedFiles
				at={location}
				key={`${location.machine} ${location.folder}`}
				opener={opener}
				place={place}
				session={session}
			/>
			{opener.sheet}
		</div>
	);
}

function ChangedFiles({
	session,
	at,
	place,
	opener,
}: {
	readonly session: SessionId;
	readonly at: Location;
	readonly place: Place;
	readonly opener: Opener;
}) {
	const { t } = useMessages(messages);
	const review = useReview(session);
	const run = review.kind === "ready" ? review.run : undefined;
	const reading = useAction();
	const opening = useAction();
	const [changes, setChanges] = useState<Changes>();
	const [asked, setAsked] = useState<Scope>();
	const { machine, folder } = at;
	const { overlap } = reading;
	// Reads may overlap (another scope, a refresh): only the latest one's answer shows.
	const latest = useRef(0);
	const read = useCallback(() => {
		if (run === undefined) return;
		const ticket = ++latest.current;
		void overlap(async (ctx) => {
			const next = await run(readChanges({ machine, folder }, asked), ctx);
			if (ticket === latest.current) setChanges(next);
		});
	}, [run, overlap, machine, folder, asked]);
	useEffect(read, [read]);

	const openFile = (from: SomeChanges, file: SomeChanges["listed"]["files"][number]) =>
		opening.overlap(async (ctx) => {
			const opened = await run?.(openedChange(from, file), ctx);
			if (opened !== undefined) opener.open(place, opened);
		});
	const listed = changes?.kind === "some" ? changes.listed : undefined;
	// Pi's version control plugin is off, or doesn't let the person in: only this part of the pane needs it.
	if (review.kind === "refused")
		return (
			<>
				<RowHeading>{t("changed")}</RowHeading>
				<ErrorLine text={review.why ?? t("noReview")} />
			</>
		);
	return (
		<>
			<RowHeading>{t("changed")}</RowHeading>
			<RowNote>{t("fileNote")}</RowNote>
			{changes?.kind === "some" && changes.scope !== undefined && changes.scopes.length > 1 ? (
				<SegmentedControl.Root<Scope>
					aria-label={t("shownChanges")}
					density="compact"
					onValueChange={([next]) => {
						if (next !== undefined) setAsked(next);
					}}
					value={[changes.scope]}
				>
					{changes.scopes.map((each) => (
						<SegmentedControl.Item data-vscode-scope={each} key={each} value={each}>
							{t(each)}
						</SegmentedControl.Item>
					))}
				</SegmentedControl.Root>
			) : null}
			<ErrorLine text={reading.error ?? opening.error} />
			{changes?.kind === "none" ? <RowNote>{t("noRepository")}</RowNote> : null}
			{listed?.files.length === 0 && listed.folders.length === 0 ? <RowNote>{t("noChanges")}</RowNote> : null}
			<RowList>
				{changes?.kind !== "some"
					? null
					: changes.listed.folders.map((each) => (
							<ChoiceRow
								Icon={FolderIcon}
								data={{ "data-vscode-new-folder": each.path }}
								description={t("newFolder", each.files)}
								key={each.path}
								name={`${each.path}/`}
								onChoose={() =>
									void reading.overlap(async (ctx) => {
										const ticket = ++latest.current;
										const next = await run?.(unfold(changes, each.path), ctx);
										if (next !== undefined && ticket === latest.current) setChanges(next);
									})
								}
							/>
						))}
				{changes?.kind !== "some"
					? null
					: changes.listed.files.map((file) => (
							<ChoiceRow
								Icon={undefined}
								data={{ "data-vscode-change": file.path }}
								description={file.status === "deleted" ? t("deleted") : undefined}
								disabled={file.status === "deleted"}
								end={file.binary ? undefined : `+${file.additions} −${file.deletions}`}
								key={file.path}
								name={file.path}
								onChoose={() => void openFile(changes, file)}
							/>
						))}
				<ActionRow
					Icon={RefreshIcon}
					data={{ "data-vscode-refresh": "" }}
					disabled={run === undefined || reading.pending}
					label={t("refresh")}
					onChoose={read}
				/>
			</RowList>
			{changes?.kind === "some" && changes.older ? <RowNote>{t("olderLeftOut")}</RowNote> : null}
			{listed?.cut === true ? <RowNote>{t("notAll")}</RowNote> : null}
		</>
	);
}
