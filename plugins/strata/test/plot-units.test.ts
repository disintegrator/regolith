import assert from "node:assert/strict";
import { it } from "node:test";
import { axisLabels, measurement, scale } from "../plot.ts";

it("chooses one decimal byte prefix from the full plotted range, including thresholds", () => {
	const bytes = 41_250_032_894;
	const { ticks, y } = scale([], bytes);
	assert.equal(measurement(bytes, "bytes"), "41.3 GB");
	assert.deepEqual(axisLabels(ticks, "bytes"), ["41.3 GB", "30.9 GB", "20.6 GB", "10.3 GB", "0 GB"]);
	assert.equal(ticks[0], bytes);
	assert.equal(y(bytes), 0);
	assert.deepEqual(axisLabels([20_000, 0, -1_000_000], "bytes"), ["0.02 MB", "0 MB", "-1 MB"]);
});

it("keeps raw percent semantics, signs and rate suffixes when compacting", () => {
	assert.equal(measurement(0.25, "%"), "0.25%");
	assert.equal(measurement(99.99, "%"), "99.99%");
	assert.equal(measurement(-0, "%"), "0%");
	assert.equal(measurement(1_234_567, "count"), "1.23M");
	assert.equal(measurement(-2_500_000_000, "per-second"), "-2.5B/s");
	assert.deepEqual(axisLabels([1000, 500, 0], "count"), ["1k", "0.5k", "0k"]);
	assert.deepEqual(axisLabels([2000, 500, 0], "per-second"), ["2k/s", "0.5k/s", "0k/s"]);
});

it("uses a common duration scale and keeps short millisecond samples precise", () => {
	assert.equal(measurement(2643, "ms"), "2643 ms");
	assert.deepEqual(axisLabels([2643, 500, 0], "ms"), ["2.64 s", "0.5 s", "0 s"]);
	assert.equal(measurement(0.75, "ms"), "750 µs");
	assert.equal(measurement(0.00000025, "s"), "250 ns");
	assert.equal(measurement(90_000, "ms"), "1.5 min");
	assert.equal(measurement(7200, "s"), "2 h");
	assert.equal(measurement(0, "s"), "0 s");
});

it("bounds extreme labels without turning a tiny reading into zero", () => {
	for (const unit of ["ms", "s", "bytes", "%", "count", "scalar", "per-second"] as const) {
		for (const value of [Number.MAX_VALUE, Number.MIN_VALUE, -1e-30]) {
			const text = measurement(value, unit);
			assert.ok(text.length <= 18, text);
			assert.match(text, /^-?[1-9].*e[+-]/);
		}
		assert.equal(measurement(NaN, unit), "—");
		assert.equal(measurement(Infinity, unit), "—");
	}
});
