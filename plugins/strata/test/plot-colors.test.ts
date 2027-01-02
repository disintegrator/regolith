import assert from "node:assert/strict";
import { it } from "node:test";
import { plotColors } from "../plot-colors.ts";

it("uses distinct hues through 100 series and spreads the first twelve around the wheel", () => {
	const colors = plotColors(Array.from({ length: 100 }, (_, i) => ({ label: `Series ${100 + i}`, id: `p.${i}` })));
	assert.equal(new Set(colors.map((c) => c.hue)).size, 100);
	assert.ok(new Set(colors.slice(12).map((c) => c.tone)).size >= 4);
	for (const [i, { hue }] of colors.slice(0, 12).entries()) {
		for (const other of colors.slice(0, i)) {
			const gap = Math.abs(other.hue - hue);
			assert.ok(Math.min(gap, 360 - gap) >= (i < 4 ? 70 : 20));
		}
	}
});

it("tracks labels when grouped rows are reordered and assigned new positional IDs", () => {
	const assign = (labels: string[]) => plotColors(labels.map((label, i) => ({ label, id: `panel.${i}` })));
	const labels = ["West", "East", "North", "South"];
	assert.deepEqual(assign(labels.toReversed()), assign(labels).toReversed());
});

it("breaks equal-label ties by stable series ID without mutating input", () => {
	const pair = [
		{ label: "Count", id: "current" },
		{ label: "Count", id: "previous" },
	];
	const colors = plotColors(Object.freeze(pair));
	assert.notEqual(colors[0].hue, colors[1].hue);
	assert.deepEqual(plotColors(pair.toReversed()), colors.toReversed());
});
