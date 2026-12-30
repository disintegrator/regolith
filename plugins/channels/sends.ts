// A post sent twice is one. Its author's client gives it an id; what it became is kept with it, in the transaction that
// stores the message.
import { createHash } from "node:crypto";
import { epochNow, invalid, obj, str, type Static, type Tx } from "@earendil-works/pi-roam/v1";
import * as Predicate from "effect/Predicate";
import type { Author, ChannelId } from "./contract.ts";
import { messages } from "./messages.ts";
import type { Tables } from "./run-rows.ts";

/** What a post is known by: the id its author's client gave it, and a digest of all that was sent. */
export const Request = obj({ requestId: str(), payload: str() });
export type Request = Static<typeof Request>;

/** `value` as one text, whichever way round its fields came. */
function inOrder(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(inOrder);
	if (!Predicate.isObject(value)) return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([, each]) => each !== undefined)
			.toSorted(([a], [b]) => (a < b ? -1 : 1))
			.map(([key, each]) => [key, inOrder(each)]),
	);
}

/** A digest of `sent`: the same for the same post, however its client wrote it down. */
export const payloadOf = (sent: unknown): string =>
	createHash("sha256")
		.update(JSON.stringify(inOrder(sent)))
		.digest("hex");

/** Whose id it is: another's of the same name is their own. The plugin sends none. */
export const authorKey = (author: Author): string =>
	author.kind === "person" ? `person:${author.person}` : author.kind === "agent" ? `agent:${author.session}` : "";

/**
 * The message `request` of `author` became already; 0: none, and it may. Refused where that id was another post's, or
 * somebody was told that it never came. Both leave the transaction with nothing written.
 */
export async function sentAs(
	tx: Tx,
	{ sends }: Tables,
	channel: ChannelId,
	author: Author,
	request: Request | undefined,
): Promise<number> {
	if (request === undefined) return 0;
	const seen = await tx.get(sends, { channel, author: authorKey(author), requestId: request.requestId });
	if (seen === undefined) return 0;
	if (seen.n === 0)
		throw invalid("args", "channels: this id was looked up before it came", {
			message: messages.message("sentTooLate"),
		});
	if (seen.payload !== request.payload)
		throw invalid("args", "channels: this id was another message's", { message: messages.message("sentOther") });
	return seen.n;
}

/** Keeps that `request` of `author` became message `n`. */
export function keepSent(
	tx: Tx,
	{ sends }: Tables,
	channel: ChannelId,
	author: Author,
	request: Request | undefined,
	n: number,
): void {
	if (request === undefined) return;
	tx.put(sends, { channel, author: authorKey(author), ...request, n, at: epochNow() });
}

/** Which message `requestId` of `author` became; 0: it never came, and never will, for this says so. */
export const Lookup = obj({ channel: str<ChannelId>(), author: str(), requestId: str() });
export async function lookUp(tx: Tx, { sends }: Tables, its: Static<typeof Lookup>): Promise<number> {
	const seen = await tx.get(sends, its);
	if (seen === undefined) tx.put(sends, { ...its, payload: "", n: 0, at: epochNow() });
	return seen?.n ?? 0;
}
