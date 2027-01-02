import assert from "node:assert/strict";
import { it } from "node:test";
import { agentTool, BACKGROUND_CONTEXT as context, checkValue, epochOf } from "@earendil-works/pi-roam/v1";
import { builtInPlugin, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { pluginRepository } from "../../../shared/testing.ts";
import { BoardKind } from "../contract.ts";
import { investigation, type Investigation } from "../investigation.ts";
import { investigationExample } from "../investigation-example.ts";
import { validatePublication } from "../planner.ts";
import { investigationTool } from "../worker-investigation.ts";

const snapshot: Investigation = {
	name: "Trial",
	from: epochOf(1000),
	to: epochOf(4000),
	stepMs: 1000,
	truncated: true,
	series: [
		{ id: "a", label: "Time", unit: "ms", aggregation: "p95", values: [2, 9, null] },
		{ id: "b", label: "Rate", unit: "per-second", values: [1, 2, 3] },
	],
	logs: [
		{ id: "r", at: epochOf(2050), traceId: "t", severity: "warn", service: "demo", message: "Synthetic warning" },
	],
	spans: [{ id: "s", traceId: "t", name: "Trial", start: epochOf(2000), durationMs: 70, status: "ok" }],
	notes: [
		{ at: epochOf(2000), series: "a", text: "Peak" },
		{ span: "s", text: "Trial" },
		{ row: "r", text: "Warning" },
		{ at: epochOf(1000), to: epochOf(2500), text: "Range" },
	],
};
const tool = investigationTool(undefined as never, "Only with explicit approval.");

const api = { details: async () => {} } as unknown as Parameters<typeof tool.execute>[1];

it("builds independent units with a shared clock, ordered flags and stable evidence links", () => {
	const pub = investigation(snapshot);
	assert.equal(validatePublication(pub), undefined);
	assert.equal(pub.definition.binding, undefined);
	assert.deepEqual(
		pub.definition.panels.map((p) => p.id),
		["a", "b", "spans", "logs"],
	);
	assert.equal(pub.definition.links.length, 5);
	assert.equal(pub.frames?.truncated, true);
	assert.deepEqual(
		pub.frames?.events.map((e) => e.id),
		["note-4", "note-1"],
	);
	assert.deepEqual(pub.frames?.blocks?.[0]?.values, [2, 9, null]);
	assert.deepEqual(
		pub.marks?.map((m) => m.focus.selection),
		[
			{ series: "a", interval: { from: 2000, to: 3000 } },
			{ span: "s" },
			{ rows: ["r"] },
			{ interval: { from: 1000, to: 2500 } },
		],
	);
	const { name, from, to, logs, spans } = snapshot;
	assert.equal(investigation({ name, from, to, logs }).definition.panels[0]?.kind, "rows");
	assert.equal(investigation({ name, from, to, spans }).definition.panels[0]?.kind, "waterfall");
});

it("dry-run and synthetic example need no workspace, board, source or authority", async () => {
	assert.equal(tool.replay, "unsafe");
	const example = investigationExample();
	assert.equal(validatePublication(example), undefined);
	assert.equal(example.definition.binding, undefined);
	const reply = await tool.execute(snapshot, api, context);
	assert.deepEqual(reply.details, { preview: true });
	assert.deepEqual(reply.structuredOutput, {
		valid: true,
		panels: 4,
		notes: 4,
		bytes: new TextEncoder().encode(JSON.stringify(investigation(snapshot))).length,
	});
	assert.equal(checkValue(tool.structuredOutputSchema, reply.structuredOutput), undefined);
	assert.deepEqual(tool.subject?.(snapshot, { structuredOutput: reply.structuredOutput, details: undefined }), {
		preview: true,
	});
	const call = { example: true } as const;
	const synthetic = await tool.execute(call, api, context);
	assert.deepEqual(synthetic.details, call);
	assert.deepEqual(synthetic.structuredOutput, call);
	assert.deepEqual(tool.subject?.(call, { structuredOutput: call, details: call }), call);
	assert.deepEqual(tool.subject?.(snapshot), { unavailable: true });
	assert.deepEqual(
		tool.subject?.(snapshot, {
			structuredOutput: { board: "one", capture: "two", text: "discard" },
			details: undefined,
		}),
		{ board: "one", capture: "two" },
	);
	assert.deepEqual(
		tool.subject?.(snapshot, {
			structuredOutput: { board: "one", capture: null, state: "unreadable" },
			details: undefined,
		}),
		{ unavailable: true },
	);
});

it("refuses ambiguous, excessive, unredacted and invalid approved snapshots without echoing evidence", async () => {
	const log = snapshot.logs![0]!;
	for (const patch of [
		{ binding: "discard" },
		{ workspace: "discard" },
		{ example: true },
		{ series: [], logs: [], spans: [] },
		{ stepMs: 2000 },
		{ notes: [{ at: 4000, text: "discard" }] },
		{ notes: [{ row: "discard", text: "discard" }] },
		{ notes: [{ at: 1000, series: "discard", text: "discard" }] },
		{ logs: [{ ...log, message: '{"token":"discard"}' }] },
		{ name: "https://example.invalid/discard" },
		{ notes: [{ span: "s", text: "Authorization: Bearer discard" }] },
		{ logs: Array.from({ length: 300 }, (_, i) => ({ ...log, id: `l${i}`, message: "discard".repeat(280) })) },
	]) {
		const value = await tool.execute({ ...snapshot, ...patch, approved: true } as Investigation, api, context);
		assert.deepEqual(value.details, { unavailable: true });
		assert.partialDeepStrictEqual(value.structuredOutput, { valid: false });
		assert.doesNotMatch(JSON.stringify(value), /discard|Synthetic warning/);
	}
});

it("publishes a single approved agent snapshot and can inspect each anchored note without a source", async (t) => {
	const folder = await pluginRepository("strata");
	const server = await testServer({ plugins: [folder, TEST_MODEL_PROVIDER], recording: "none" }, context);
	t.after(() => server.close(context));
	const h = await testHarness(server, { plugins: [folder, builtInPlugin("mentions")] }, context);
	t.after(() => h.close(context));
	const code = `
  const send=tools.${agentTool(BoardKind.name, "investigation")};
  const inspect=tools.${agentTool(BoardKind.name, "inspect")};
  const sample=await send({example:true});
  const data=${JSON.stringify(snapshot)};
  const preview=await send(data);
  const receipt=await send({...data,approved:true});
  const frozen=await inspect(receipt);
  const anchors=frozen.rows[0].anchors;
  const notes=[];
  for(const anchor of anchors){
   const {rows}=await inspect({...receipt,anchor});
   if(rows[0].anchor.author.kind!=='agent')throw Error('No agent attribution');
   notes.push(rows[0].anchor.note);
  }
  return {sample,valid:preview.valid,version:frozen.version,truncated:frozen.truncated,notes};`;
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await h.ask("Use only synthetic snapshots.", context)).status, "done");
	const result = h.results().at(-1)!;
	assert.equal(result.isError, false, result.text);
	assert.deepEqual(JSON.parse(result.text.split("Output:\n").at(-1)!), {
		sample: { example: true },
		valid: true,
		version: "investigation.v1",
		truncated: true,
		notes: snapshot.notes?.map((n) => n.text),
	});
});
