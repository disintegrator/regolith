import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, HowToVoteIcon } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { RAVEN_SWITCHES, RavenTools } from "./contract.ts";
import { messages } from "./messages.ts";
import { RavenPane } from "./pane-token.ts";
import { paneRoute, RavenPaneView } from "./raven-pane.tsx";

// Let the theme distinguish Raven from other uses of Roam's ballot icon.
function RavenIcon() {
	return <HowToVoteIcon data-raven-icon="" />;
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(SessionParts, [
		sidePart({
			token: RavenPane,
			title: messages.message("title"),
			icon: RavenIcon,
			component: RavenPaneView,
			route: paneRoute,
			// Drawn anew it would lose the place in the review and what is being typed there.
			keepMounted: true,
		}),
	]);
	switchesPage(self, RavenTools, {
		makeRow: CheckRow,
		title: messages.message("toolsTitle"),
		icon: RavenIcon,
		switches: RAVEN_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: {
			open_review: { label: messages.message("toolOpen") },
			describe_review: { label: messages.message("toolDescribe") },
			add_inquiry: { label: messages.message("toolAdd") },
			remove_inquiry: { label: messages.message("toolRemove") },
			order_inquiries: { label: messages.message("toolOrder") },
			focus_review: { label: messages.message("toolFocus") },
			configure_review: { label: messages.message("toolConfigure") },
			reply_to_comments: { label: messages.message("toolComments") },
			reply_to_followups: { label: messages.message("toolReply") },
			check_diagram: { label: messages.message("toolDiagram") },
		},
	});
});
