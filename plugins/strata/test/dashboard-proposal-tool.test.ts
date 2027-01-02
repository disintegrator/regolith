// The code-mode registration and the actual worker call. Only a disposable harness
// with a scripted faux response. No MCP settings, external data or network target.
import assert from "node:assert/strict";
import { it } from "node:test";
import { agentTool, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	ids,
	person,
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, withChordHost } from "@earendil-works/pi-roam/v1/worker";
import { pluginRepository } from "../../../shared/testing.ts";
import { BoardKind } from "../contract.ts";
import { importDashboard } from "../source/dashboard-import.ts";
import { dashboardTool, proposeDashboardTool } from "../worker-dashboard.ts";

it("submits a portable recipe privately through the worker with no replay or recipient oracle", async (t) => {
	assert.equal(proposeDashboardTool.replay, "unsafe");
	const repository = await pluginRepository("strata");
	const server = await testServer({ plugins: [repository, TEST_MODEL_PROVIDER], recording: "none" }, context);
	t.after(() => server.close(context));
	const worker = await testHarness(server, { plugins: [repository, builtInPlugin("mentions")] }, context);
	t.after(() => worker.close(context));
	const workspace = worker.workspace;
	const ann = await person(server, { name: "Ann", in: [workspace] }, context);
	const page = await server.client(ann, context);
	const { thing: board } = await server.host.root(
		async (ctx) =>
			makeThing(
				await ctx.get(Things, {}),
				BoardKind,
				{ workspace, by: { kind: "person", person: ann.person }, name: "Trial", input: {} },
				ctx,
			),
		context,
	);
	const submit = agentTool(BoardKind.name, "propose-dashboard");
	const code = `
		const starter=await tools.${agentTool(BoardKind.name, "dashboard")}({});
		const recipe=JSON.parse(starter.json);
		recipe.filters=[{name:"site",label:"Region",value:"private-filter"}];
		const input={board:${JSON.stringify(board)},base:1,person:${JSON.stringify(ann.person)},recipe};
		const submit=tools.${submit};
		const accepted=await submit(input);
		const unknown=await submit({...input,person:"unknown"});
		const stale=await submit({...input,base:2});
		const unsafe=await submit({...input,recipe:{...recipe,title:"https://example.invalid/private"}});
		return {accepted,unknown,stale,unsafe};`;
	worker.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await worker.ask("Test a synthetic draft.", context)).status, "done");
	const result = worker.results().at(-1)!;
	assert.equal(result.isError, false);
	assert.deepEqual(JSON.parse(result.text.split("Output:\n").at(-1)!), {
		accepted: { submitted: true },
		unknown: { submitted: true },
		stale: { submitted: false },
		unsafe: { submitted: false },
	});
	await page.root(async (ctx) => {
		const ref = await ctx.get(BoardKind.contract, { workspace, thing: board });
		const draft = await ref.dashboardProposal!({}, ctx);
		assert.ok(draft);
		assert.equal(draft.recipe.filters[0]?.value, "private-filter");
		assert.equal(await ref.loadDashboard!({}, ctx), null);
		assert.equal(ref.manifest!.value.revision, 1);
		const execute = (recipe: typeof draft.recipe) =>
			proposeDashboardTool.execute(
				{ board, person: ann.person, base: 1, recipe },
				undefined as never,
				withChordHost(worker.host, context),
			);
		const rejected = { submitted: false };
		for (const recipe of [
			{ ...draft.recipe, bindings: [{ tool: "private" }] },
			{ ...draft.recipe, approval: true },
			{ ...draft.recipe, frames: { data: "private" } },
			{ ...draft.recipe, title: "Authorization: Bearer private" },
		]) {
			const reply = await execute(recipe);
			assert.deepEqual(reply.structuredOutput, rejected);
			assert.deepEqual(reply.output, [{ type: "text", text: JSON.stringify(rejected) }]);
		}
		assert.equal((await ref.dashboardProposal!({}, ctx))?.id, draft.id);
		const gone = await proposeDashboardTool.execute(
			{ board: ids.thing("private-missing", BoardKind), person: ann.person, base: 1, recipe: draft.recipe },
			undefined as never,
			withChordHost(worker.host, context),
		);
		assert.deepEqual(gone.structuredOutput, rejected);
		assert.deepEqual(gone.output, [{ type: "text", text: JSON.stringify(rejected) }]);

		const example = await dashboardTool.execute({ example: "multi-source" }, undefined as never, context);
		assert.ok(example.structuredOutput?.valid);
		const { recipe, presentation } = importDashboard(example.structuredOutput.json);
		assert.ok(presentation);
		const propose = (spec: typeof presentation) =>
			proposeDashboardTool.execute(
				{ board, person: ann.person, base: 1, recipe, presentation: spec },
				undefined as never,
				withChordHost(worker.host, context),
			);
		assert.deepEqual((await propose(presentation)).structuredOutput, { submitted: true });
		const replacement = await ref.dashboardProposal!({}, ctx);
		assert.deepEqual(replacement?.recipe, recipe);
		assert.deepEqual(await ref.dashboardPresentation!({ base: 1, recipe }, ctx), presentation);
		const bad = await propose({
			sourceHints: [{ alias: "sender", server: "https://discard.invalid", tool: "get_datadog_metric" }],
		});
		assert.deepEqual(bad.structuredOutput, rejected);
		assert.deepEqual(bad.output, [{ type: "text", text: JSON.stringify(rejected) }]);
		assert.equal((await ref.dashboardProposal!({}, ctx))?.id, replacement?.id);
		assert.equal(await ref.loadDashboard!({}, ctx), null);
	}, context);
});
