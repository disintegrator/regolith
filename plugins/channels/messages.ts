import { channelsPlugin } from "./plugin.ts";

export const messages = channelsPlugin.messages({
	en: {
		channel: "Channel",
		tickRead: "Read",
		tickWrite: "Post",
		tickManage: "Manage",
		nothingWritten: "A message needs words.",
		tooLong: "This message is too long. Put the long part in a document and mention it.",
		threadGone: "This thread isn't here any more.",
	},
});
