// A saved one-shot recipe does not make old windows valid. Only a server-selected range can do that.
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { dashboardClaimWindow, dashboardRangeEnd, dashboardWindow } from "../source/dashboard-args.ts";

const minute = 60000;
const latest = Date.UTC(2026, 5, 1);
const now = latest + minute - 1;
const oldest = latest - 30 * 86400000;

it("keeps the rolling freshness bound for manual and automatic claims", () => {
	for (const refresh of [0, 60, 300] as const) {
		const recipe = { minutes: 15 as const, refresh };
		const previous = dashboardWindow(15, latest - 2 * minute);
		assert.ok(dashboardClaimWindow(recipe, previous, null, now));
		assert.equal(dashboardClaimWindow(recipe, previous, null, now + 1), false);
		assert.equal(dashboardClaimWindow(recipe, dashboardWindow(15, latest + minute), null, now), false);
		assert.equal(dashboardClaimWindow(recipe, dashboardWindow(15, oldest), null, now), false);
	}
});

it("pins an explicit claim to its approved duration, aligned UTC end and non-refreshing recipe", () => {
	for (const minutes of [15, 30, 60] as const) {
		const recipe = { minutes, refresh: 0 as const };
		for (const end of [oldest, latest]) {
			const window = dashboardWindow(minutes, end);
			assert.ok(dashboardClaimWindow(recipe, window, end, now));
			assert.equal(dashboardClaimWindow(recipe, window, end + minute, now), false);
			assert.equal(dashboardClaimWindow({ minutes, refresh: 60 }, window, end, now), false);
			assert.equal(dashboardClaimWindow({ minutes: minutes === 15 ? 30 : 15, refresh: 0 }, window, end, now), false);
			assert.throws(() => dashboardClaimWindow(recipe, { ...window, from: epochOf(window.from + 1) }, end, now));
		}
		for (const end of [oldest - minute, latest + minute])
			assert.equal(dashboardClaimWindow(recipe, dashboardWindow(minutes, end), end, now), false);
	}
	for (const bad of [oldest - 1, latest - 1, latest + 1, -1, NaN, Infinity])
		assert.equal(dashboardRangeEnd(bad, now), false);
});
