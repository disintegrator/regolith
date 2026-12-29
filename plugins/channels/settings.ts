// A channel's settings as they are kept.
import {
	type Ctx,
	type FacetHost,
	int,
	obj,
	type PiRoamPrincipal,
	type Reference,
	str,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { callerKey, type Things } from "@earendil-works/pi-roam/v1/server";
import * as Effect from "effect/Effect";
import { fromRoam } from "../../shared/roam.ts";
import { ChannelId, ChannelKind, Settings } from "./contract.ts";
import { channelsPlugin } from "./plugin.ts";

export const SettingsOf = channelsPlugin.thingValue(ChannelKind, "settings", {
	version: 1,
	schema: obj({
		/** How an answer is posted: `whole`, `folded`, `link`, or "" for the default of the channel's place. */
		answers: str(),
		/** How many runs may go at once. */
		cap: int(),
	}),
	empty: { answers: "", cap: 5 },
});

/** Channel `channel`'s settings for the plugin's own server code, wherever the channel lives. */
export const ChannelSettings = channelsPlugin.local("channel-settings", {
	version: 1,
	params: { channel: ChannelId },
	members: { settings: Settings },
});

export function serveSettings(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ChannelSettings, ({ channel }, self) => ({
		// Only `configure` writes them, checked by the contract.
		settings: SettingsOf.at(self, channel).value as Watchable<Settings>,
	}));
}

/** How a channel gives an answer. */
export type Form = Exclude<Settings["answers"], "">;

/** `answers` as set, else what its place does: a Global channel is open to all, so it gets no answer's words. */
export function formOf({ answers }: Settings, inGlobal: boolean): Form {
	return answers !== "" ? answers : inGlobal ? "link" : "folded";
}

const SERVER = callerKey({ kind: "server" });

/** How channel `channel` gives an answer now, `ctx` holding what is read. */
export const formIn = Effect.fnUntraced(function* (
	ctx: Pick<Ctx<PiRoamPrincipal>, "get">,
	things: Reference<typeof Things>,
	channel: ChannelId,
) {
	const { settings } = yield* fromRoam(() => ctx.get(ChannelSettings, { channel }));
	return formOf(settings.value, yield* livesInGlobal(things, channel));
});

/** Whether channel `channel` lives in Global, where everyone in this Pi can read it. */
export const livesInGlobal = (things: Reference<typeof Things>, channel: ChannelId) =>
	fromRoam(async (call) => {
		// Global sees no channel of a project's.
		const workspace = await things.pi({}, call);
		return (await things.answerOf({ workspace, thing: channel, callerKey: SERVER }, call)) !== null;
	});
