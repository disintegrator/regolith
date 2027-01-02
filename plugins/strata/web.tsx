import { plotMessages } from "./plot-messages.ts";
import { liveMessages } from "./live-messages.ts";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { MonitoringIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { askMessages } from "./ask-messages.ts";
import { authorMessages } from "./author-messages.ts";
import { Board, BOARD_READ } from "./board-view.tsx";
import { BoardKind, BoardView } from "./contract.ts";
import { dashboardMessages } from "./dashboard-messages.ts";
import { sampleMessages } from "./dashboard-sample-messages.ts";
import { dashboardEditorMessages } from "./dashboard-editor-messages.ts";
import { mcpMessages } from "./mcp-messages.ts";
import { registerMentions } from "./mention-web.tsx";
import { messages } from "./messages.ts";
import { onceMessages } from "./once-messages.ts";
import { pilotMessages } from "./pilot-messages.ts";
import { projectDashboardMessages } from "./project-dashboard-messages.ts";
import { boardRoute } from "./route.ts";
import { viewMessages } from "./view-messages.ts";

export function boardPage(component: typeof Board = Board) {
	return defineFacet((_host, self) => {
		thingPage(self, BoardKind, {
			title: messages.message("kindTitle"),
			icon: MonitoringIcon,
			views: [
				{
					id: BoardView,
					title: messages.message("view"),
					area: "main",
					read: BOARD_READ,
					component,
					route: boardRoute,
				},
			],
		});
		registerMentions(self);
		self.contribute(Translations, [
			...messages.translations,
			...dashboardMessages.translations,
			...sampleMessages.translations,
			...projectDashboardMessages.translations,
			...dashboardEditorMessages.translations,
			...onceMessages.translations,
			...mcpMessages.translations,
			...pilotMessages.translations,
			...plotMessages.translations,
			...liveMessages.translations,
			...viewMessages.translations,
			...authorMessages.translations,
			...askMessages.translations,
		]);
	});
}

export default boardPage();
