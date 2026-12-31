// What an agent's `open_review` hands the page: a conversation, and the change the agent
// saw last, by Raven's name for it. That name only tells whether the person sees an older one. It opens nothing.
import { checkValue } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

export type Spot = { readonly conversation: ConversationKey; readonly review?: string | undefined };

const REVIEW = /^[\w-]{1,100}$/;

/** `spot` in one word: `ShownPart` takes a text. A review whose name doesn't fit in is left out. */
export const wordOf = ({ conversation, review }: Spot): string =>
	review !== undefined && REVIEW.test(review) ? `${conversation}~${review}` : conversation;

export function spotOf(word: string): Spot | undefined {
	const [conversation = "", review, ...more] = word.split("~");
	if (more.length > 0 || checkValue(ConversationKey, conversation) !== undefined) return undefined;
	if (review === undefined) return { conversation: conversation as ConversationKey };
	return REVIEW.test(review) ? { conversation: conversation as ConversationKey, review } : undefined;
}
