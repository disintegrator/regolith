import { formatTime } from "@earendil-works/pi-roam/v1";
import { channelsPlugin } from "./plugin.ts";

const CLOCK: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
const WEEKDAY: Intl.DateTimeFormatOptions = { weekday: "long" };
const DAY: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
const DAY_IN_YEAR: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };

export const messages = channelsPlugin.messages({
	en: {
		channel: "Channel",
		tickRead: "Read",
		tickWrite: "Post",
		tickManage: "Manage",
		tickEdit: "Edit",
		nothingWritten: "A message needs words.",
		tooLong: "This message is too long. Put the long part in a document and mention it.",
		notYours: "Only people and agents post in a channel.",
		noAccess: "You have no access to this channel here.",
		threadGone: "This thread isn't here any more.",

		// The page
		channels: "Channels",
		channelView: "Messages",
		newChannel: "New channel",
		newChannelIn: "New channel in",
		channelMessages: "Messages in this channel",
		thread: "Thread",
		threadMessages: "Messages in this thread",
		backToChannel: "Back to the channel",
		message: "message",
		theAgent: "An agent",
		thePlugin: "Channels",
		writeInChannel: "Message the channel…",
		writeInThread: "Reply in this thread…",
		readOnly: "You can read this channel, but not write in it.",
		emptyTitle: "Nothing here yet",
		emptyWrite: "Write the first message. A reply to a message starts a thread.",
		emptyRead: "Nobody has written in this channel yet.",
		loading: "Loading messages…",
		loadingEarlier: "Loading earlier messages…",
		retry: "Try again",
		channelStart: "The start of this channel",
		toEnd: "Go to the newest message",
		replies: (count: number) => (count === 1 ? "1 reply" : `${count} replies`),
		replyTo: (name: string) => `Reply to ${name}`,
		repliesTo: (count: number, name: string) =>
			`${count === 1 ? "1 reply" : `${count} replies`} to ${name}, open the thread`,
		sentToday: (at: number) => formatTime(at, CLOCK),
		sentYesterday: (at: number) => `Yesterday ${formatTime(at, CLOCK)}`,
		sentThisWeek: (at: number) => `${formatTime(at, WEEKDAY)} ${formatTime(at, CLOCK)}`,
		sentThisYear: (at: number) => `${formatTime(at, DAY)}, ${formatTime(at, CLOCK)}`,
		sentBefore: (at: number) => `${formatTime(at, DAY_IN_YEAR)}, ${formatTime(at, CLOCK)}`,
		alsoHere: "Also in this channel",
		person: "person",
		handle: "Handle",
		handles: "Handles",
		handleNote: "Its name is what people write after @ in a channel to start work.",
		instructions: "Instructions",
		noInstructions: "No instructions",
		instructionsNote: "What every session it starts is told first. A change reaches the sessions started after it.",
		instructionsPlaceholder: "You fix bugs in this repository. Add a test for each one…",
		model: "Model",
		modelNote: "Without a model of its own, it works with what new sessions start with here.",
		save: "Save",
		cancel: "Cancel",
	},
});
