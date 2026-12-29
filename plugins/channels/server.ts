import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveHandles } from "./handles.ts";

export default defineFacet((host) => {
	serveHandles(host);
});
