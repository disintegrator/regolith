import assert from "node:assert/strict";
import { Previews } from "../previews.ts";
import { epoch, fixture } from "./fixture.ts";

// The production definition has one binding. For the distinct case, submit 60 separate resolved
// panel plans for one board with the same clock; do not claim that it has 60 simultaneous bindings.
for (const mode of ["shared", "distinct", "unpaced"]) {
	const cache = new Previews();
	const plans = Array.from({ length: 60 }, (_, i) => {
		const definition = fixture(mode === "shared" ? 60 : 1, 3_600_000, 10_000);
		if (mode !== "shared") definition.scope.service = `api-${i}`;
		return { board: "panels", actor: "reader", base: 1, revision: 1, definition };
	});
	const ready: number[] = [];
	let refused = 0;
	let invalid = 0;
	const start = performance.now();
	const width = mode === "distinct" ? 8 : 60;
	for (let i = 0; i < plans.length; i += width) {
		await Promise.all(
			plans.slice(i, i + width).map(async (plan) => {
				const result = await cache.read(plan, epoch).catch(() => undefined);
				if (!result) {
					refused++;
					return;
				}
				const { frames } = result;
				if (
					frames.truncated ||
					frames.coverage.to !== epoch ||
					frames.series.length !== 2 ||
					frames.series.some((s) => s.samples.length !== 360)
				) {
					invalid++;
					return;
				}
				ready.push(performance.now() - start);
			}),
		);
	}
	console.log({ mode, ready: ready.length, refused, invalid, first: ready[0], last: ready.at(-1), ...cache.stats() });
	assert.equal(invalid, 0);
	if (mode !== "unpaced") assert.equal(ready.length, 60);
}
