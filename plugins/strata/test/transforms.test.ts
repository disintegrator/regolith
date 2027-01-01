import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import type { Series, Transform } from "../model.ts";
import { transformed } from "../transforms.ts";

function line(id: string, values: (number | null)[], start = 0, offsetMs = 0): Series {
	return {
		id,
		label: id,
		unit: "bytes",
		aggregation: "last",
		stepMs: 10,
		offsetMs,
		samples: values.map((value, i) => ({ at: epochOf(start + i * 10), value })),
	};
}
function expression(operation: Transform["operation"], left = "a", right = "b"): Transform {
	return { id: operation, label: `Computed ${operation}`, operation, left, right };
}
it("appends dependent series on the aligned left clock without mutating either input", () => {
	const sources = [line("a", [1, 4, 0, null, 3, 10], 5, 100), line("b", [6, 2, 0, null], 15, 100)];
	const original = structuredClone(sources);
	const expressions = [
		expression("difference"),
		expression("sum", "difference", "a"),
		expression("ratio", "sum", "b"),
	];
	assert.deepEqual(transformed(sources, undefined), sources);
	const result = transformed(sources, expressions);
	assert.deepEqual(sources, original);
	assert.deepEqual(result.slice(0, 2), sources);
	assert.deepEqual(result.slice(2), [
		{
			...line("difference", [null, -2, -2, null, null, null], 105),
			label: "Computed difference",
			aggregation: "difference",
		},
		{ ...line("sum", [null, 2, -2, null, null, null], 105), label: "Computed sum", aggregation: "sum" },
		{
			...line("ratio", [null, 1 / 3, -1, null, null, null], 105),
			label: "Computed ratio",
			aggregation: "ratio",
			unit: "scalar",
		},
	]);
});
it("matches by timestamp rather than array position or nearest neighbor", () => {
	const a = line("a", [4, 5], 0, 20);
	for (const [b, expected] of [
		[line("b", [1, 2, 3], 5, 5), [6, 8]],
		[line("b", [1, 2, 3], 5, 6), [null, null]],
		[line("b", []), [null, null]],
	] as const) {
		const result = transformed([a, b], [expression("sum")]);
		assert.deepEqual(
			result[2].samples.map((s) => s.value),
			expected,
		);
	}
});
it("keeps finite signed results within bounds and propagates gaps and undefined ratios", () => {
	const max = Number.MAX_SAFE_INTEGER;
	const a = line("a", [max, -max, 0, 4, -4, null, 4, 1]);
	const b = line("b", [1, -1, 0, 0, -0, 1, null, Number.MIN_VALUE]);
	const results = transformed([a, b], [expression("sum"), expression("ratio"), expression("difference")]);
	assert.deepEqual(
		results[2].samples.map((s) => s.value),
		[null, null, 0, 4, -4, null, null, 1],
	);
	assert.deepEqual(
		results[3].samples.map((s) => s.value),
		[max, max, null, null, null, null, null, null],
	);
	assert.deepEqual(
		results[4].samples.map((s) => s.value),
		[max - 1, -max + 1, 0, 4, -4, null, null, 1],
	);
});
