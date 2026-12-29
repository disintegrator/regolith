// The button in the row below a composer's field: a menu of what VS Code can open from the conversation it writes to.
import { IconButton } from "@earendil-works/elanor-react";
import { lastName, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	CodeIcon,
	ErrorLine,
	Menu,
	SettingsIcon,
	useMessages,
	DescriptionIcon,
	FolderIcon,
	CallSplitIcon,
} from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { VsCodePane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { useOpener, useTargetWords } from "./use-opener.tsx";
import { useWork } from "./use-work.ts";
import styles from "./vscode.module.css";

/** Nothing on the start screen: no session works anywhere yet. */
export function VsCodeButton({ where }: ComposerButtonProps) {
	return where.session === undefined ? null : (
		<SessionButton conversation={where.conversation} session={where.session} />
	);
}

function SessionButton({
	session,
	conversation,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey | undefined;
}) {
	const { t } = useMessages(messages);
	const { location, place, file, shown } = useWork(session, conversation);
	const opener = useOpener(session);
	const { pick } = opener;
	const words = useTargetWords();
	const side = useSessionSide();
	const elsewhere = file !== undefined && file.place.machine !== place?.machine;
	return (
		<>
			<Menu.Root>
				<Menu.Trigger
					render={
						<IconButton
							aria-label={t("button")}
							className={styles.button}
							data-vscode-button=""
							hierarchy="tertiary"
							title={t("button")}
						/>
					}
				>
					<CodeIcon />
				</Menu.Trigger>
				<Menu.Portal>
					<Menu.Positioner side="top" sideOffset={4}>
						<Menu.Popup data-vscode-menu="">
							<Menu.Group>
								{location === null ? <Menu.GroupLabel>{t("nowhere")}</Menu.GroupLabel> : null}
								{place === undefined ? null : (
									<Menu.GroupLabel data-vscode-target="">{`${place.name ?? t("aMachine")}: ${words(place)}`}</Menu.GroupLabel>
								)}
								<Menu.Item
									data-vscode-open="folder"
									disabled={place === undefined || !location}
									icon={<FolderIcon />}
									onClick={() => {
										if (place !== undefined && location)
											opener.open(place, { kind: "folder", path: location.folder });
									}}
								>
									{t("openFolder")}
								</Menu.Item>
								{pick === undefined || place === undefined || !location ? null : (
									<Menu.Item
										data-vscode-open="other"
										icon={<DescriptionIcon />}
										onClick={() => pick(place, location.folder)}
									>
										{t("openOther")}
									</Menu.Item>
								)}
								{side === undefined || !location ? null : (
									<Menu.Item
										data-vscode-open="change"
										icon={<CallSplitIcon />}
										onClick={() => side.open(VsCodePane, shown.changesOf ?? conversation)}
									>
										{t("openChange")}
									</Menu.Item>
								)}
								{place === undefined ? null : (
									<Menu.Item
										data-vscode-choose=""
										icon={<SettingsIcon />}
										onClick={() => opener.choose(place)}
									>
										{t("where")}
									</Menu.Item>
								)}
							</Menu.Group>
							{file === undefined ? null : (
								<>
									<Menu.Separator />
									<Menu.Group>
										{elsewhere ? (
											<Menu.GroupLabel data-vscode-file-target="">
												{`${file.place.name ?? t("aMachine")}: ${words(file.place)}`}
											</Menu.GroupLabel>
										) : null}
										<Menu.Item
											data-vscode-open="file"
											icon={<DescriptionIcon />}
											onClick={() => opener.open(file.place, { kind: "file", path: file.path })}
											title={t("fileNote")}
										>
											{t("openFile", lastName(file.path))}
										</Menu.Item>
										{elsewhere ? (
											<Menu.Item
												data-vscode-choose="file"
												icon={<SettingsIcon />}
												onClick={() => opener.choose(file.place)}
											>
												{t("whereOf", file.place.name ?? t("aMachine"))}
											</Menu.Item>
										) : null}
									</Menu.Group>
								</>
							)}
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
			<ErrorLine text={opener.error} />
			{opener.sheet}
		</>
	);
}
