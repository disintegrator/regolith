import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ForumIcon, Recommended, thingPage } from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { CHANNEL_READ, ChannelScreen } from "./channel-view.tsx";
import { ChannelRowEnd, ChannelsGroup } from "./channels-group.tsx";
import { ChannelKind, ChannelView } from "./contract.ts";
import { messages } from "./messages.ts";
import { registerPeople } from "./people-mention.tsx";
import { channelsPlugin } from "./plugin.ts";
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
	});
	self.contribute(CodingRailSections, [
		// Between Pinned (10) and the tree of projects (50).
		{ slot: "body", part: channelsPlugin.id("group"), order: 30, component: ChannelsGroup },
	]);
	self.contribute(CodingRailRows, [{ kind: ChannelKind.name, line: ChannelRowEnd }]);
	// "New Channel" in a project's own menu.
	self.contribute(Recommended, [{ place: Project, kinds: [ChannelKind] }]);
	registerPeople(self);
	self.contribute(Translations, messages.translations);
});
