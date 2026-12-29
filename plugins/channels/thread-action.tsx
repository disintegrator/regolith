// "Open channel thread" in the menu of a session's row. The menu asks at once and outside React whether an item applies,
// so what the server says of the sessions is held for as long as the page lives.
import type { FacetSelf, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { ForumIcon, pageHold, useHeld } from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions } from "@earendil-works/pi-roam/v1/web/coding";
import { useEffect } from "react";
import { type Origin, Origins } from "./contract.ts";
import { messages } from "./messages.ts";
import { channelsPlugin } from "./plugin.ts";
import { spotRoute } from "./spot-route.ts";

export function registerThreadAction(self: FacetSelf): void {
	pageHold(self, OriginsHold);
	self.contribute(CodingRailActions, [
		{
			id: channelsPlugin.id("open-thread"),
			title: messages.message("openThread"),
			icon: ForumIcon,
			order: 72,
			appliesTo: (row) => row.kind === "workspace" && origins.has(row.workspace),
			run: async (row, _ctx, links) => {
				const origin = origins.get(row.workspace);
				if (origin === undefined) return;
				const { channel, root } = origin;
				// Through the session, which works for a guest of it alone; the view goes on to the project where it can.
				links.open(
					{ kind: "thing", workspace: row.workspace, thing: channel },
					{ kind: "app", app: CodingApp, piece: spotRoute.format({ root, n: root }) },
				);
			},
		},
	]);
}

/** Where the sessions came from that the reader may go back from, by session. */
let origins: ReadonlyMap<WorkspaceId, Origin> = new Map();

const LIST = ["list"] as const;
const NO_PARAMS = {};

function OriginsHold() {
	const held = useHeld(Origins, NO_PARAMS, LIST);
	const list = held.kind === "ready" ? held.held.data.list : undefined;
	useEffect(() => {
		origins = new Map(list?.map((origin) => [origin.session, origin]));
	}, [list]);
	return null;
}
