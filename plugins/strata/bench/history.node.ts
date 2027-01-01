import assert from "node:assert/strict";
import { checkout } from "../checkout.ts";
import type { Frames, Series } from "../model.ts";
import { validatePublication } from "../planner.ts";
import { fixture } from "./fixture.ts";

// Shared by the command-line measurement and the browser case. The ranked result alone crosses the bridge.
export async function rankedHistory(days: number, count: number) {
	assert.ok([1, 7, 30].includes(days) && [1000, 10000].includes(count), "Expected 1|7|30 days and 1000|10000 series");
	const duration = days * 86_400_000;
	const width = 1000;
	const definition = fixture(1, duration, duration / width);
	const coverage = definition.scope.window;
	const top: { series: Series; score: number }[] = [];
	let sourceBytes = 0;
	const beforeRSS = process.memoryUsage().rss;
	const start = performance.now();
	for (let i = 0; i < count; i += 2) {
		const { series } = checkout({ ...definition, scope: { ...definition.scope, service: `api-${i}` } }, false);
		assert.equal(series.length, 2);
		for (const line of series) {
			line.id = `s${i}-${line.id}`;
			line.label = line.id;
			assert.equal(line.samples.length, width);
			sourceBytes += Buffer.byteLength(JSON.stringify(line)) + 1;
			const score = line.samples.reduce((sum, sample) => sum + (sample.value ?? 0), 0) / width;
			if (top.length === 8 && score <= top[7].score) continue;
			top.push({ series: line, score });
			top.sort((a, b) => b.score - a.score);
			if (top.length > 8) top.pop();
		}
	}
	const frames: Frames = {
		version: "top",
		coverage,
		truncated: true,
		series: top.map((item) => item.series),
		spans: [],
		logs: [],
		events: [],
	};
	delete definition.binding;
	const publication = { definition, frames };
	assert.equal(validatePublication(publication), undefined);
	const outputBytes = Buffer.byteLength(JSON.stringify(publication));
	return { publication, width, sourceBytes, outputBytes, beforeRSS, sourceAndSelectMs: performance.now() - start };
}
