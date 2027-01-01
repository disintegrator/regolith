import { strataPlugin } from "./plugin.ts";
import * as server from "./server-messages.ts";

export const messages = strataPlugin.messages({
	en: {
		...server.en,
		kindTitle: "Strata board",
		view: "Investigation",
		tickRead: "Read evidence",
		tickDiscuss: "Mark and discuss evidence",
		tickEdit: "Edit the board, run templates and pin evidence",
	},
	de: {
		...server.de,
		kindTitle: "Strata-Board",
		view: "Untersuchung",
		tickRead: "Belege lesen",
		tickDiscuss: "Belege markieren und besprechen",
		tickEdit: "Board bearbeiten, Vorlagen ausführen und Belege anheften",
	},
});
