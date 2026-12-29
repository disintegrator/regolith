import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveMarks, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { Labelled, LabelledSessions, Labels, SessionLabels } from "./contract.ts";

export default defineFacet((host, self) => {
	self.contribute(Preferences, [Labels]);
	serveMarks(host, [SessionLabels, Labelled]);
	serveSelections(host, [LabelledSessions]);
});
