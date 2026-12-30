// Whether two messages, one after the other, are one person's or agent's going on: the list then sets them closer.
import type { Author, Message } from "./contract.ts";

const FIVE_MINUTES = 5 * 60_000;

/**
 * Whether `message` goes on from `previous`: by the same writer, within five minutes of the same day. What is marked, as
 * sent with a button or written for agents, stands by itself, so that its mark is read with it.
 */
export function continues(previous: Message, message: Message): boolean {
	const writer = writerOf(message.author);
	return (
		writer !== undefined &&
		writer === writerOf(previous.author) &&
		!previous.pressed &&
		!message.pressed &&
		message.audience !== "agents" &&
		previous.audience === message.audience &&
		message.at - previous.at <= FIVE_MINUTES &&
		new Date(message.at).toDateString() === new Date(previous.at).toDateString()
	);
}

/** Who wrote it, as shown: names alone tell nobody apart, for two sessions can share a handle. The plugin: none. */
function writerOf(author: Author): string | undefined {
	switch (author.kind) {
		case "person":
			return `${author.person} ${author.name}`;
		case "agent":
			return `${author.session} ${author.handle}`;
		case "plugin":
			return undefined;
	}
}
