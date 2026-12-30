import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ForumIcon, Recommended, SmartToyIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { ChannelMake } from "./channel-make.tsx";
import { ChannelSettings, SETTINGS_READ } from "./channel-settings.tsx";
import { CHANNEL_READ, ChannelScreen } from "./channel-view.tsx";
import { ChannelRowEnd, ChannelRowIcon, ChannelsGroup } from "./channels-group.tsx";
import { ChannelKind, ChannelView, HandleKind } from "./contract.ts";
import { registerHandles } from "./handle-mention.tsx";
import { HANDLE_READ, HandleMake, HandleSettings } from "./handle-settings.tsx";
import { registerMessageEntry } from "./message-entry.tsx";
import { messages } from "./messages.ts";
import { registerPeople } from "./people-mention.tsx";
import { registerProjects } from "./project-mention.tsx";
import { channelsPlugin } from "./plugin.ts";
import { registerThreadAction } from "./thread-action.tsx";
import { registerThreadPane } from "./thread-pane.tsx";
import { spotRoute } from "./spot-route.ts";

export default defineFacet((_host, self) => {
	thingPage(self, ChannelKind, {
		title: messages.message("channel"),
		icon: ForumIcon,
		views: [
			{
				id: ChannelView,
				title: messages.message("channelView"),
				area: "main",
				component: ChannelScreen,
				route: spotRoute,
				read: CHANNEL_READ,
			},
		],
		make: { component: ChannelMake },
		settings: { component: ChannelSettings, read: SETTINGS_READ },
	});
	thingPage(self, HandleKind, {
		title: messages.message("handle"),
		icon: SmartToyIcon,
		views: [],
		configuration: true,
		// Who may change one is its own matter: it says what agents are told.
		face: { share: true },
		make: { component: HandleMake },
		settings: { component: HandleSettings, read: HANDLE_READ },
	});
	registerHandles(self);
	registerMessageEntry(self);
	registerThreadPane(self);
	registerThreadAction(self);
	self.contribute(CodingRailSections, [
		// Between Pinned (10) and the tree of projects (50).
		{ slot: "body", part: channelsPlugin.id("group"), order: 30, component: ChannelsGroup },
	]);
	self.contribute(CodingRailRows, [{ kind: ChannelKind.name, icon: ChannelRowIcon, line: ChannelRowEnd }]);
	// "New Channel" in a project's own menu.
	self.contribute(Recommended, [{ place: Project, kinds: [ChannelKind] }]);
	registerPeople(self);
	registerProjects(self);
	self.contribute(Translations, messages.translations);
});
