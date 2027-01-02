/**
 * timeout 30 node --import @earendil-works/pi-roam/v1/testing/register plugins/strata/bench/highlights.ts
 * Full highlights for the inspector and three panels, varying a 5 s brush over a fixed synthetic snapshot.
 * Rows is the size of each of spans and logs; 50k exceeds publication limits. No rendering or initial load.
 * Compare fresh columns, scoped reuse and scoped reuse with a resident engine after eight warmups.
 */
import { readFile } from "node:fs/promises";
import { epochPlus } from "@earendil-works/pi-roam/v1";
import { checkout, demo } from "../checkout.ts";
import { bloodEngine, jsEngine } from "../engine-core.ts";
import { captureInspector, highlights } from "../inspection.ts";
import type { Capture } from "../model.ts";
import { summary } from "./summary.ts";

function snapshot(n: number): Capture {
	const { definition } = demo();
	const frames = checkout(definition, false);
	const { from } = definition.scope.window;
	const at = (i: number) => epochPlus(from, Math.floor((i * 240000) / n));
	const trace = (i: number) => `t${Math.floor(i / 10)}`;
	frames.spans = Array.from({ length: n }, (_, i) => ({
		...frames.spans[0],
		id: `s${i}`,
		start: at(i),
		durationMs: i % 80,
		traceId: trace(i),
	}));
	frames.logs = Array.from({ length: n }, (_, i) => ({
		...frames.logs[1],
		id: `l${i}`,
		at: at(i),
		traceId: i % 9 ? trace(i) : undefined,
	}));
	return { definition, frames, createdAt: from, revision: 1, id: "synthetic" };
}
const bytes = await readFile(new URL("../blood/strata.wasm", import.meta.url));
const blood = await bloodEngine(Uint8Array.from(bytes).buffer);
for (const rows of [2000, 50000]) {
	const capture = snapshot(rows);
	for (const engine of [jsEngine, blood]) {
		for (const mode of engine.resident ? ["one-off", "reuse", "resident"] : ["one-off", "reuse"]) {
			const view = mode === "resident" ? engine.resident!() : engine;
			const inspect = captureInspector(capture);
			const times: number[] = [];
			let hits = 0;
			for (let i = -8; i < (rows === 2000 ? 100 : 24); i++) {
				const from = epochPlus(capture.definition.scope.window.from, Math.abs(i * 7919) % 230000);
				const selection = { interval: { from, to: epochPlus(from, 5000) } };
				const start = performance.now();
				for (const id of [undefined, "trend", "trace", "logs"]) {
					const result =
						mode === "one-off"
							? highlights(view, capture, selection, id, id && "trend")
							: inspect(view, selection, id, id && "trend");
					hits += result.spanIds.size + result.rowIds.size + result.matches.size + result.related.size;
				}
				if (i >= 0) times.push(performance.now() - start);
			}
			view.dispose?.();
			console.log({ rows, mode, engine: engine.kind, hits, ms: summary(times) });
		}
	}
}
