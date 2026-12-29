// A channel's settings as they are kept, before anything reads them: beside the plugin's own server part, a reader of the
// test's.
import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	defineFacet,
	int,
	method,
	obj,
	plugin,
	str,
	until,
} from "@earendil-works/pi-roam/v1";
import { kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { ChannelId, ChannelKind } from "../contract.ts";
import { channelsPlugin } from "../plugin.ts";
import channelsServer from "../server.ts";
import { SettingsOf } from "../settings.ts";

const Settings = obj({ answers: str(), cap: int() });
const reader = plugin("test.reader");
const Reader = reader.local("settings", {
	version: 1,
	params: { channel: ChannelId },
	members: { settings: Settings, set: method(Settings) },
});

it("start at each place's default and five runs, and keep what is set", async () => {
	const facet = defineFacet((host) => {
		host.serve(Reader, ({ channel }, object) => {
			const settings = SettingsOf.at(object, channel);
			return { settings: settings.value, set: (next, ctx) => settings.update(() => next, ctx) };
		});
	});
	const root = fileURLToPath(new URL("../", import.meta.url));
	const k = await kindServer({ name: channelsPlugin.name, root, server: channelsServer }, ChannelKind, context, [
		{ name: reader.name, facet },
	]);
	try {
		const channel = await k.thingIn(k.pi, "general");
		await k.host.root(async (ctx) => {
			const { settings, set } = await ctx.get(Reader, { channel });
			assert.deepEqual(settings.value, { answers: "", cap: 5 });
			await set({ answers: "link", cap: 2 }, ctx);
			const now = await until(settings, ({ cap }) => cap === 2, within("the settings", ctx));
			assert.deepEqual(now, { answers: "link", cap: 2 });
		}, context);
	} finally {
		await k.close();
	}
});
