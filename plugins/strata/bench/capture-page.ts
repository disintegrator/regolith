// Opt-in benchmark: isolated signed-in Pi, not a connection to an existing installation.
import { after, before } from "node:test";
import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import {
	builtInPlugin,
	type Viewport,
	type OpenedPage,
	openPage,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { getThingWith, makeAsAgents } from "@earendil-works/pi-roam/v1/worker/harness";
import { pluginRepository } from "../../../shared/testing.ts";
import type { Publication } from "../model.ts";
import { BoardKind, BoardView } from "../contract.ts";

const folder = await pluginRepository("strata");
export function capturePage(viewport: Viewport, publication: Publication) {
	let page: OpenedPage;
	let agent: TestHarness;
	let address: string;
	before(async () => {
		page = await openPage(
			{
				plugins: [folder, TEST_MODEL_PROVIDER],
				viewport,
				as: owner,
				serviceWorker: "Reopen a cached document on a constrained connection",
			},
			context,
		);
		agent = await testHarness(page.server, { plugins: [folder, builtInPlugin("mentions")] }, context);
		address = await agent.host.root(
			async (ctx) => {
				const here = await ctx.get(Workspace, { workspace: agent.workspace });
				const board = await makeAsAgents(
					here,
					undefined,
					BoardKind,
					{ name: "Synthetic sample", input: { publication } },
					ctx,
				);
				const ref = await getThingWith(BoardKind, board, "read", ctx);
				return `/at/w/${agent.workspace}/t/${board}/-/capture/${ref.manifest.value.latest}?view=${BoardView}`;
			},
			within("create a synthetic capture", context),
		);
	});
	after(async () => {
		try {
			await agent?.close(context);
		} finally {
			await page?.close(context);
		}
	});

	return () => ({ page, address });
}
