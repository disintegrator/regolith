import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, idOf, withTicks } from "@earendil-works/pi-roam/v1";
import { owner, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { RavenTools } from "../contract.ts";

// The old server seeded with replies and one other tool switched off.
const previous = `
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { switchesValue, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { ravenPlugin } from "./plugin.ts";
const names = ["open_review", "describe_review", "add_inquiry", "remove_inquiry", "order_inquiries",
	"focus_review", "configure_review", "reply_to_followups", "check_diagram"] as const;
const tools = toolSwitches(names, "Raven");
tools.seed.input.disabled.push("reply_to_followups", "focus_review");
const kind = ravenPlugin.thing("tools", tools);
const switches = ravenPlugin.thingValue(kind, "switches", switchesValue(names));
export default defineFacet((host) => serveToolSwitches(host, kind, names, switches));`;

it("keeps replies disabled on upgrade and lets the person enable comment replies independently", async () => {
	const repository = await pluginRepository("raven");
	const path = join(repository, "plugins/raven/server.ts");
	const current = await readFile(path);
	await writeFile(path, previous);
	const server = await testServer({ plugins: [repository] }, context);
	try {
		const things = await thingsStore(server.host, context);
		const row = (await things.placesIn(things.pi, context)).find(({ kind }) => kind === RavenTools.name);
		const thing = idOf(RavenTools, row!)!;
		await writeFile(path, current);
		await server.apply(context);
		await server.host.root(
			async (ctx) => {
				const tools = withTicks(await ctx.get(RavenTools.contract, { workspace: things.pi, thing }), "edit")!;
				assert.deepEqual(tools.disabled.value, ["focus_review", "reply_to_comments", "reply_to_followups"]);
				assert.deepEqual(await tools.switchTool({ tool: "reply_to_comments", on: true }, ctx), [
					"focus_review",
					"reply_to_followups",
				]);
			},
			within("the upgraded switches", context),
			{ principal: await owner(server, context) },
		);
	} finally {
		await server.close(context);
	}
});
