// Whose answer it is: what of a session's transcript goes to the thread that started it (SPEC.md, section 6). Pure, over
// the entries of its main conversation since its run last settled, oldest first.
import { AssistantEntry } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey, drawnInput, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { MessageEntry, type MessageSpot } from "./contract.ts";

/** A final answer and the entry it is in. */
export type Answer = { readonly conversation: ConversationKey; readonly entry: number; readonly text: string };

/** What the entries say, whichever way the run ended. An entry's number rises through the whole session. */
export type Conclusion = {
	/** What the thread gets once the work settled; null: nothing. */
	readonly answer: Answer | null;
	/** Whether the thread gets the line when the work failed or stopped instead. */
	readonly line: boolean;
	/** The answer the thread gets before that line: one given before somebody asked for what then failed. */
	readonly beforeLine: Answer | null;
	/** The newest answer, whoever asked for it; 0: none. */
	readonly answeredUpTo: number;
	/** The newest input or step of the agent's, which names a failure; 0: none. */
	readonly newest: number;
};

/** Who asked, over some stretch: the channel, a person in the session itself, or neither. */
type Asked = { readonly channel: boolean; readonly own: boolean };

const NOBODY: Asked = { channel: false, own: false };
const onlyOwn = ({ channel, own }: Asked): boolean => own && !channel;

export function conclude(entries: readonly EntryRecord[]): Conclusion {
	// In all, up to the newest answer, since the answer before, and since the newest answer of the thread's.
	let all = NOBODY;
	let answered = NOBODY;
	let since = NOBODY;
	let after = NOBODY;
	let answer: Answer | null = null;
	let answeredUpTo = 0;
	let newest = 0;
	for (const entry of entries) {
		const from = askedBy(entry);
		if (from !== undefined) newest = entry.id;
		if (from === "channel" || from === "own")
			[all, since, after] = [
				{ ...all, [from]: true },
				{ ...since, [from]: true },
				{ ...after, [from]: true },
			];
		if (!AssistantEntry.is(entry)) continue;
		newest = entry.id;
		const text = finalText(entry);
		if (text === undefined) continue;
		answeredUpTo = entry.id;
		answered = all;
		if (!onlyOwn(since)) {
			answer = { conversation: conversationKey(entry.conversationId), entry: entry.id, text };
			after = NOBODY;
		}
		since = NOBODY;
	}
	// What was asked after the newest answer is the next stretch's.
	if (onlyOwn(answered)) answer = null;
	return {
		answer,
		line: !onlyOwn(all) && !onlyOwn(since),
		// Followed by nobody's question, an answer such as "I asked a helper" was a step of what then failed.
		beforeLine: after.channel || after.own ? answer : null,
		answeredUpTo,
		newest,
	};
}

/** Whether the channel's message `n` is among `entries`: only this plugin writes their kind. */
export function placed(entries: readonly EntryRecord[], spot: Pick<MessageSpot, "channel" | "n">): boolean {
	return entries.some((entry) => isMessage(entry, spot));
}

export function isMessage(entry: EntryRecord, { channel, n }: Pick<MessageSpot, "channel" | "n">): boolean {
	if (entry.kind !== MessageEntry.kind) return false;
	const spot = drawnInput(entry)?.data as MessageSpot | undefined;
	return spot?.channel === channel && spot.n === n;
}

/** Whether `conclude` reads `entry`: an input, or a message of the agent's. */
export function counts(entry: EntryRecord): boolean {
	return inputAuthor(entry) !== undefined || AssistantEntry.is(entry);
}

/**
 * Who asked with `entry`, if it is an input: by its author, for a person's widget or comment in the session is theirs
 * whatever plugin placed it. A helper's report, another agent's message or a plugin's news asks nothing of its own.
 */
function askedBy(entry: EntryRecord): "channel" | "own" | "neither" | undefined {
	const author = inputAuthor(entry);
	if (author === undefined) return undefined;
	if (entry.kind === MessageEntry.kind) return "channel";
	return author.kind === "person" ? "own" : "neither";
}

/** The words of `entry` when they end a run: said to the end, cut off by the model's limit, or with no call to follow. */
function finalText(entry: EntryRecord): string | undefined {
	const message = entry.model?.[0];
	if (message?.role !== "assistant") return undefined;
	const { stopReason, content } = message;
	const ends =
		stopReason === "stop" ||
		stopReason === "length" ||
		(stopReason === "toolUse" && content.every(({ type }) => type !== "toolCall"));
	const text = content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
	return ends && text.trim() !== "" ? text : undefined;
}
