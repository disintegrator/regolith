// Entries of a session's transcript as Pi Roam writes them, for what reads them in memory.
import { AssistantEntry } from "@earendil-works/pi-roam/v1";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { MessageEntry } from "../contract.ts";

/** The kind of what is typed in a session. */
const INPUT = "pi.harness.input";
const PERSON = { kind: "person", person: "p1", name: "Ann" };

function input(id: number, kind: string, author: unknown, data: unknown = {}): EntryRecord {
	return {
		id,
		conversationId: "c1",
		kind,
		data: kind === INPUT ? { author } : { harness: "drawn", author, drawn: data },
		model: [{ role: "user", content: [{ type: "text", text: "asked" }] }],
	} as unknown as EntryRecord;
}

/** Message `n` of the channel "c". */
export const message = (id: number, n = id): EntryRecord =>
	input(id, MessageEntry.kind, PERSON, { channel: "c", root: 1, n, text: "asked" });
/** What a person typed in the session itself, or placed there with another plugin's widget. */
export const typed = (id: number, kind = INPUT): EntryRecord => input(id, kind, PERSON);
export const helper = (id: number): EntryRecord => input(id, INPUT, { kind: "subagent", name: "helper" });
export const other = (id: number): EntryRecord => input(id, INPUT, { kind: "agent", session: "s2" });
export const news = (id: number): EntryRecord => input(id, "a.news", { kind: "plugin", plugin: "a.b" });

/** The agent's words, which end its run unless `stopReason` says otherwise. */
export const answer = (id: number, text: string, stopReason = "stop", calls = 0): EntryRecord =>
	({
		id,
		conversationId: "c1",
		kind: AssistantEntry.kind,
		data: {},
		model: [
			{
				role: "assistant",
				stopReason,
				content: [{ type: "text", text }, ...Array.from({ length: calls }, () => ({ type: "toolCall" }))],
			},
		],
	}) as unknown as EntryRecord;
