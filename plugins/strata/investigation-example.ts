// Local transcript illustration only. Never open or create a board for this card.
import { checkout, demo } from "./checkout.ts";
import type { Publication } from "./model.ts";

export function investigationExample(): Publication {
	const { definition, marks } = demo();
	const { scope, panels, links } = definition;
	const frames = checkout(definition, false);
	return {
		definition: { scope, panels, links },
		frames: { ...frames, version: "investigation.v1" },
		marks,
	};
}
