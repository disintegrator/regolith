// The ⌘K commands. A side entry's `commands` are mounted at the session's frame, so they are there whichever of its views
// has the focus: the File pane too.
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ErrorLine, SheetFrame, useCommand, useMessages, useSheet } from "@earendil-works/pi-roam/v1/web";
import type { SideCommandsProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { ChooseWhere, OpenChange, OpenFolder, OpenOtherFile, OpenShownFile } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { useOpener } from "./use-opener.tsx";
import { useWork } from "./use-work.ts";

export function VsCodeCommands({ session, conversation, open }: SideCommandsProps<ConversationKey | undefined>) {
	const { location, place, file, shown } = useWork(session, conversation);
	const opener = useOpener(session);
	const works = location ? location : undefined;
	useCommand(
		OpenFolder,
		place === undefined || works === undefined
			? undefined
			: () => opener.open(place, { kind: "folder", path: works.folder }),
	);
	useCommand(
		OpenShownFile,
		file === undefined ? undefined : () => opener.open(file.place, { kind: "file", path: file.path }),
	);
	const { pick } = opener;
	useCommand(
		OpenOtherFile,
		place === undefined || works === undefined || pick === undefined ? undefined : () => pick(place, works.folder),
	);
	// Always a conversation: without one the pane would stay at the one it showed last.
	useCommand(OpenChange, works === undefined ? undefined : () => open(shown.changesOf ?? conversation));
	useCommand(ChooseWhere, place === undefined ? undefined : () => opener.choose(place));
	return (
		<>
			{opener.sheet}
			<Refused error={opener.error} />
		</>
	);
}

/** A command has no place of its own to say why it was refused. */
function Refused({ error }: { readonly error: string | undefined }) {
	const { t } = useMessages(messages);
	const sheet = useSheet();
	const { open } = sheet;
	useEffect(() => {
		if (error !== undefined) open("refused");
	}, [error, open]);
	return error !== undefined && sheet.isOpen("refused") ? (
		<SheetFrame onClose={() => sheet.close()} title={t("title")}>
			<ErrorLine text={error} />
		</SheetFrame>
	) : null;
}
