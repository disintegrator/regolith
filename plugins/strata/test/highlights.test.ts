import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { epochPlus } from "@earendil-works/pi-roam/v1";
import { checkout, demo } from "../checkout.ts";
import { bloodEngine, jsEngine } from "../engine-core.ts";
import { captureInspector, highlights } from "../inspection.ts";

function snapshot() {
	const { definition } = demo();
	const frames = checkout(definition, false);
	return { id: "a", revision: 1, createdAt: definition.scope.window.from, definition, frames };
}

it("shares three immutable time columns across panels and brushes, not snapshot replacements", async () => {
	const bytes = await readFile(new URL("../blood/strata.wasm", import.meta.url));
	const stats = { copies: 0, hits: 0, overflows: 0, fallbacks: 0 };
	const blood = await bloodEngine(Uint8Array.from(bytes).buffer, stats);
	const resident = blood.resident!();
	const capture = snapshot();
	const { logs, spans } = capture.frames;
	const from = logs[1].at;
	logs.splice(2, 0, { ...logs[1], id: "duplicate" });
	spans.push({ ...spans[0], start: from, durationMs: 0, id: "instant" });
	const inspect = captureInspector(capture);
	inspect(resident, { span: "payment" });
	assert.equal(stats.copies, 0);
	for (const offset of [-1, 0, 1, 1000]) {
		const selection = { interval: { from: epochPlus(from, offset), to: epochPlus(from, offset + 1) } };
		for (const id of [undefined, "trace", "logs", "trend"]) {
			const result = inspect(resident, selection, id, "trend");
			assert.deepEqual(result, highlights(jsEngine, capture, selection, id, "trend"));
			assert.equal(result.spanIds.has("instant"), offset === 0);
			assert.equal(result.rowIds.has("duplicate"), offset === 0);
		}
	}
	assert.deepEqual(stats, { copies: 3, hits: 45, overflows: 0, fallbacks: 0 });
	const next = snapshot();
	const brush = { interval: next.definition.scope.window };
	assert.deepEqual(captureInspector(next)(resident, brush), highlights(jsEngine, next, brush));
	assert.equal(stats.copies, 6);
	assert.ok(inspect(resident, brush).spanIds.has("instant"));
	resident.dispose?.();
});

it("one-off inspections see mutable inputs without sharing a cache", () => {
	const capture = snapshot();
	const { logs, spans } = capture.frames;
	const from = logs[1].at;
	const selection = { interval: { from, to: epochPlus(from, 1) } };
	const before = highlights(jsEngine, capture, selection);
	assert.ok(before.rowIds.has("retry-1") && before.spanIds.has("payment"));
	logs[1].at = epochPlus(from, 1);
	spans[1].durationMs = 1;
	const after = highlights(jsEngine, capture, selection);
	assert.ok(!after.rowIds.has("retry-1") && !after.spanIds.has("payment"));
});
