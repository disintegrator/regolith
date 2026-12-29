import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CodingRailActions, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { LABEL_SESSION, LabelsSection } from "./labels-section.tsx";
import { messages } from "./messages.ts";
import { labelsPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	self.contribute(CodingRailSections, [
		// Between Pinned (10) and the tree of projects (50).
		{ slot: "body", part: labelsPlugin.id("section"), order: 20, component: LabelsSection },
	]);
	self.contribute(CodingRailActions, [LABEL_SESSION]);
	self.contribute(Translations, messages.translations);
});
