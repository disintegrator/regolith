// Where a channel lives, whichever place it is seen from: a Global channel seen from a project stays a Global one.
import { type PiRoamPrincipal, type Reference, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { callerKey, type Things } from "@earendil-works/pi-roam/v1/server";
import { fromRoam } from "../../shared/roam.ts";
import type { ChannelId } from "./contract.ts";

const SERVER = callerKey({ kind: "server" } satisfies PiRoamPrincipal);

/** The place `channel` lives in, as `workspace` reaches it. */
export const homeOf = (things: Reference<typeof Things>, workspace: WorkspaceId, channel: ChannelId) =>
	fromRoam(async (call): Promise<WorkspaceId> => {
		const [here, seen] = await Promise.all([
			things.answerOf({ workspace, thing: workspace, callerKey: SERVER }, call),
			things.answerOf({ workspace, thing: channel, callerKey: SERVER }, call),
		]);
		const depth = seen?.depth ?? -1;
		// The places above, the nearest first: the server is let in on each.
		const place = depth === 0 ? workspace : here?.above?.[depth - 1];
		if (place === undefined) throw new Error(`channels: ${channel} is nowhere above ${workspace}`);
		return place;
	});
