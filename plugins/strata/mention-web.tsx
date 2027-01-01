import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { MonitoringIcon } from "@earendil-works/pi-roam/v1/web";
import { mentionType } from "@earendil-works/pi-roam/v1/web/mentions";
import { BoardView } from "./contract.ts";
import { EvidenceMention } from "./mention.ts";
import { messages } from "./messages.ts";
import { boardRoute } from "./route.ts";

export { evidenceMention } from "./mention.ts";

export function registerMentions(self: FacetSelf): void {
	mentionType(self, EvidenceMention, {
		title: messages.message("kindTitle"),
		icon: MonitoringIcon,
		open: ({ workspace, board, ...spot }) => ({
			kind: "target",
			target: { kind: "thing", workspace, thing: board },
			to: { kind: "view", view: BoardView, piece: boardRoute.format({ kind: "capture", ...spot }) },
		}),
	});
}
