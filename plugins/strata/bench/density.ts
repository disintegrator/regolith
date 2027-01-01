// Run each case in a fresh process. The fixture adapter ranks series before publication.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { bloodEngine } from "../engine-core.ts";
import { rankedHistory } from "./history.node.ts";

const days = Number(process.argv[2]);
const count = Number(process.argv[3]);
const wasm = await readFile(new URL("../blood/strata.wasm", import.meta.url));
const engine = await bloodEngine(Uint8Array.from(wasm).buffer);
const { publication, width, sourceBytes, outputBytes, beforeRSS, sourceAndSelectMs } = await rankedHistory(days, count);
const { definition, frames } = publication;
const { coverage } = frames;
const returned = performance.now();
let points = 0;
for (const line of frames.series) {
	const times = Float64Array.from(line.samples, (item) => item.at + line.offsetMs);
	const values = Float64Array.from(line.samples, (item) => item.value ?? NaN);
	points += engine.extrema(times, values, coverage.from, coverage.to, width).length;
}
assert.equal(engine.kind, "blood");
assert.equal(points, 8 * width);
console.log(
	JSON.stringify({
		days,
		count,
		step: definition.scope.stepMs,
		sourceBytes,
		outputBytes,
		points,
		sourceAndSelectMs,
		projectMs: performance.now() - returned,
		beforeRSS,
		peakRSS: process.resourceUsage().maxRSS * 1024,
	}),
);
