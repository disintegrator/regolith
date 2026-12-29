// Opening in VS Code from any part of the page: at once where the target is known, after its question where not; and a
// file the person picks first, in Pi's own picker.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useAction, useComponent, useMessages, useSheet } from "@earendil-works/pi-roam/v1/web";
import { FilePicker } from "@earendil-works/pi-roam/v1/web/files";
import { type ReactNode, useRef, useState } from "react";
import { type Place, useDesk } from "./desk.ts";
import type { Opened } from "./link.ts";
import { messages } from "./messages.ts";
import { keepTarget, openInVsCode } from "./opening.ts";
import { TargetSheet } from "./target-sheet.tsx";
import { formatAddress, type VsCodeTarget } from "./target.ts";

export type Opener = {
	readonly open: (place: Place, opened: Opened) => void;
	/** Asks for a file of the machine, starting in `folder`, then opens it; none while Pi's files plugin is off. */
	readonly pick: ((place: Place, folder: string) => void) | undefined;
	/** Asks where the machine is, also when it is known. */
	readonly choose: (place: Place) => void;
	/** Why the last one didn't open. */
	readonly error: string | undefined;
	/** The question or the picker while it is open: the caller renders it. */
	readonly sheet: ReactNode;
};

const TARGET = "target";
const PICKER = "picker";

export function useOpener(session: SessionId): Opener {
	const run = useDesk();
	const action = useAction();
	const sheet = useSheet();
	const [asked, setAsked] = useState<{ readonly place: Place; readonly opened: Opened | undefined }>();
	const [picking, setPicking] = useState<{ readonly place: Place; readonly folder: string }>();
	const picker = useComponent(FilePicker);
	// Followed once the sheet's own step back in the history landed: the two would cancel each other.
	const next = useRef<(() => void) | undefined>(undefined);

	const follow = (target: VsCodeTarget, opened: Opened) =>
		void action.overlap((ctx) => run(openInVsCode(target, opened), ctx));
	const show = (id: string) =>
		sheet.open(id, {
			ended: () => {
				const then = next.current;
				next.current = undefined;
				then?.();
			},
		});
	const ask = (place: Place, opened: Opened | undefined) => {
		setAsked({ place, opened });
		show(TARGET);
	};
	const open = (place: Place, opened: Opened) =>
		place.decision.kind === "open" ? follow(place.decision.target, opened) : ask(place, opened);
	return {
		open,
		pick:
			picker === undefined
				? undefined
				: (place, folder) => {
						setPicking({ place, folder });
						show(PICKER);
					},
		choose: (place) => ask(place, undefined),
		error: action.error,
		sheet: (
			<>
				{picking === undefined || !sheet.isOpen(PICKER) ? null : (
					// It browses as the person may from the session: Pi's own rule for its files, not this plugin's.
					<FilePicker
						machine={picking.place.machine}
						onClose={() => sheet.close()}
						onPick={(path) => {
							next.current = () => open(picking.place, { kind: "file", path });
							sheet.close();
						}}
						start={picking.folder}
						workspace={session}
					/>
				)}
				{asked === undefined || !sheet.isOpen(TARGET) ? null : (
					<TargetSheet
						onClose={() => sheet.close()}
						onSave={(target) => {
							const { place, opened } = asked;
							void action.overlap((ctx) => run(keepTarget(place.machine, target), ctx));
							if (opened !== undefined) next.current = () => follow(target, opened);
							sheet.close();
						}}
						opens={asked.opened !== undefined}
						place={asked.place}
					/>
				)}
			</>
		),
	};
}

/** Where `place` opens, in words: "gh-megatron over SSH". */
export function useTargetWords(): (place: Place) => string {
	const { t } = useMessages(messages);
	return ({ decision }) => {
		if (decision.kind === "ask") return t("asks");
		const { target } = decision;
		return target.kind === "local" ? t("onThisComputer") : t("overSsh", formatAddress(target.address));
	};
}
