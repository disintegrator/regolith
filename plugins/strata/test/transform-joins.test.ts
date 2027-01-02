import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { unpack } from "../columns.ts";
import type { Block, Transform } from "../model.ts";
import { transformed } from "../transforms.ts";

const origin = Date.UTC(2025, 0, 1);
function block(id: string, shift: number, offsetMs: number, values: Block["values"]): Block {
	return {
		id,
		label: id,
		unit: "bytes",
		aggregation: "sum",
		start: epochOf(origin + shift - offsetMs),
		stepMs: 10000,
		offsetMs,
		values,
	};
}
const steps: Transform[] = [
	{ id: "delta", label: "Delta", left: "a", right: "b", operation: "difference" },
	{ id: "added", label: "Added", left: "b", right: "delta", operation: "sum" },
	{ id: "factor", label: "Factor", left: "added", right: "a", operation: "ratio" },
];

it("preserves each left clock when a derived input switches sides", () => {
	const a = unpack(block("a", 0, 60000, [12, 9, 0, null, 16, 1, 3]));
	const b = unpack(block("b", 10000, 3600000, [1, 2, 3, null, 4]));
	const rows = transformed([a, b], steps);
	assert.deepEqual(
		rows.map((row) => row.id),
		["a", "b", "delta", "added", "factor"],
	);
	assert.deepEqual(
		rows.slice(2).map((row) => row.samples.map((s) => s.value)),
		[
			[null, 8, -2, null, null, -3, null],
			[9, 0, null, null, 1],
			[1, null, null, null, 1],
		],
	);
	assert.deepEqual(
		rows.slice(2).map((s) => [s.offsetMs, s.samples[0]!.at, s.unit]),
		[
			[0, origin, "bytes"],
			[0, origin + 10000, "bytes"],
			[0, origin + 10000, "scalar"],
		],
	);
	assert.deepEqual(
		a.samples.map((s) => s.value),
		[12, 9, 0, null, 16, 1, 3],
	);
});

it("matches an independent exact-time lookup across starts, lengths, signed zero and both ends of the window", () => {
	const a = unpack(block("a", 0, 10000, [0, -0, 1, Number.MAX_SAFE_INTEGER, 4, null, 6, -1, 2]));
	for (const shift of [-90000, -30001, -30000, -1, 0, 1, 20000, 80000, 90000]) {
		const b = unpack(block("b", shift, 30000, [0, 1, -1, -0, Number.MIN_VALUE, 3, null, 0]));
		const right = new Map(b.samples.map((sample) => [sample.at + b.offsetMs, sample.value]));
		const [, , ratio, difference] = transformed(
			[a, b],
			[{ id: "ratio", label: "Ratio", operation: "ratio", left: "a", right: "b" }, steps[0]!],
		);
		for (const row of [ratio!, difference!]) {
			const expected = a.samples.map((sample) => {
				const at = sample.at + a.offsetMs;
				const other = right.get(at);
				const number =
					other == null || sample.value === null
						? NaN
						: row.id === "ratio"
							? sample.value / other
							: sample.value - other;
				return { at, value: Math.abs(number) <= Number.MAX_SAFE_INTEGER ? number : null };
			});
			assert.deepEqual(row.samples, expected);
		}
	}
});
