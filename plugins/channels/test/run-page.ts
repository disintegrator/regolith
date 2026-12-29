// What the tests of a run in the whole app share: the plugin with short waits, and how a person starts one.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ids, TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { message } from "./page.ts";
import type { world } from "./world.ts";

/** The plugin with a short quiet: a test needn't sit out the three seconds before work counts as settled. */
const QUICK = await pluginRepository("channels");
const pace = join(QUICK, "plugins/channels/pace.ts");
await writeFile(pace, (await readFile(pace, "utf8")).replace(/QUIET_MS = \d+/, "QUIET_MS = 300"));

/** What a page of runs loads. */
export const RUN_PLUGINS = [QUICK, TEST_MODEL_PROVIDER];
type Made = Awaited<ReturnType<typeof world>>;
export const modelOf = (provider: Awaited<ReturnType<Made["makeModels"]>>) => ({
	provider,
	model: ids.model("faux-1"),
	thinking: "off" as const,
});

export const card = (n: number) => `${message(n)} [data-run]`;
export const standing = (n: number) => `document.querySelector('${card(n)}')?.getAttribute("data-run")`;
