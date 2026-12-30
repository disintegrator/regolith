// Sending a post so that it is there once, also where the answer to it is lost: it has an id of its own, by which the
// channel says whether it came. One that isn't known to have come keeps its id, so that the same sent again isn't posted
// twice.
import { isChordError } from "@earendil-works/pi-roam/v1";

/** How long the channel may take to say whether a post came. */
const LOOKUP_MS = 10_000;

export type SendWords = {
	/** It isn't there, and won't be. */
	readonly never: string;
	/** Nobody can tell. */
	readonly unsure: string;
	/** What was sent before it was changed is there. */
	readonly earlier: string;
};

/** Refused, nothing was posted: any other failure leaves that open. */
const isRefusal = (error: unknown) => isChordError(error, "forbidden") || isChordError(error, "invalid");

/** One field's way of sending. `key`: all that is sent, as one text. It throws what the writer is to read. */
export function safeSender(limit = LOOKUP_MS) {
	let open: { readonly id: string; readonly key: string } | undefined;
	return async (
		key: string,
		post: (id: string) => Promise<unknown>,
		lookup: ((id: string) => Promise<number | null>) | undefined,
		words: SendWords,
	): Promise<void> => {
		/** Whether the post `id` came. */
		const came = async (id: string) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const late = new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => reject(new Error("no answer in time")), limit);
			});
			try {
				return (await Promise.race([lookup!(id), late])) !== null;
			} catch {
				throw new Error(words.unsure);
			} finally {
				clearTimeout(timer);
			}
		};
		if (open !== undefined && open.key !== key) {
			const isThere = await came(open.id);
			open = undefined;
			if (isThere) throw new Error(words.earlier);
		}
		open ??= { id: crypto.randomUUID(), key };
		const { id } = open;
		try {
			await post(id);
		} catch (error) {
			if (isRefusal(error) || lookup === undefined) {
				open = undefined;
				throw error;
			}
			const isThere = await came(id);
			open = undefined;
			if (!isThere) throw new Error(words.never);
		}
		open = undefined;
	};
}
