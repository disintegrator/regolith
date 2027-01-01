// The only data a drag or copy takes: the destination to open and opaque IDs. Never titles, notes or samples.
import { obj, opt, type Static, str, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { defineMentionType, mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import type { BoardId } from "./contract.ts";
import { strataPlugin } from "./plugin.ts";

// Only server-issued IDs, not free-form event IDs or path segments such as '.' and '..'.
const id = { min: 1, max: 96, pattern: "^[a-zA-Z0-9_:-]+$" };
const Subject = obj({
	workspace: WorkspaceId, // Includes Pi itself (the empty workspace ID).
	board: str<BoardId>(id),
	capture: str(id),
	anchor: str(id),
	thread: opt(str(id)),
});
export type EvidenceSubject = Static<typeof Subject>;
export const EvidenceMention = defineMentionType(strataPlugin.id("evidence"), Subject);

/** A deliberate copy or drag, not a send. Never use board data for the label (visible before any access check). */
export function evidenceMention({ workspace, board, capture, anchor, thread }: EvidenceSubject) {
	const subject = { workspace, board, capture, anchor, ...(thread === undefined ? {} : { thread }) };
	return mentionPart(EvidenceMention, subject, thread === undefined ? "Strata evidence" : "Strata thread");
}
