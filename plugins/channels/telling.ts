// What a thread is told once its session's work came to an end: an answer in the form the channel gives it, or a line of
// the plugin's own. Pure.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { Answer } from "./answers.ts";
import { MESSAGE_BYTES_MAX, type Notice } from "./contract.ts";
import type { Form } from "./settings.ts";
import { lineOf, type Told } from "./store.ts";

/** Something to tell, and the entry of the session it is known by: the same is told once. */
export type Telling = Answer | { readonly entry: number; readonly notice: Notice };

/** `telling` of the run of `session` and the handle called `handle`, as a message. */
export function told(
	telling: Telling,
	{ session, handle, form }: { readonly session: SessionId; readonly handle: string; readonly form: Form },
): Told {
	if ("notice" in telling) return lineOf(telling.notice);
	const { conversation, entry, text } = telling;
	const said = form === "link" ? undefined : cutTo(text, MESSAGE_BYTES_MAX);
	return {
		author: { kind: "agent", session, handle },
		kind: said?.cut === true ? "cut-answer" : "answer",
		parts: said === undefined ? [] : [said.text],
		audience: form === "folded" ? "details" : "everyone",
		answer: { session, conversation, entry },
	};
}

/** How large a message's parts are as they are sent to a page. */
export function bytesOf(parts: unknown): number {
	return Buffer.byteLength(JSON.stringify(parts));
}

/**
 * `text` so that a message of it is at most `max` bytes: cut after a paragraph, else after a line, else after a word,
 * and never inside a character. The first of these that keeps at least half of what fits.
 */
export function cutTo(text: string, max: number): { readonly text: string; readonly cut: boolean } {
	if (bytesOf([text]) <= max) return { text, cut: false };
	let [fits, over] = [0, text.length];
	while (over - fits > 1) {
		const middle = Math.floor((fits + over) / 2);
		if (bytesOf([text.slice(0, middle)]) <= max) fits = middle;
		else over = middle;
	}
	// Never between the two halves of a character: half of one is escaped, which takes more bytes than all of it.
	const head = text.slice(0, fits);
	const at = ["\n\n", "\n", " "].map((end) => head.lastIndexOf(end)).find((place) => place >= fits / 2);
	return { text: head.slice(0, at ?? fits).trimEnd(), cut: true };
}
