// A message's place in the address: what is written is read back, and anything else typed there is refused.
import assert from "node:assert/strict";
import { it } from "node:test";
import { spotRoute } from "../spot-route.ts";

it("reads back what it writes", () => {
	for (const spot of [undefined, { root: 7, n: 7 }, { root: 7, n: 41 }])
		assert.deepEqual(spotRoute.parse(spotRoute.format(spot)), { value: spot, inner: [] });
});

it("refuses what names no message", () => {
	for (const typed of ["7", "7/x", "0/1", "07/8", "7/8.5", "7/-8", "9/7", "7/8/9", "/8"])
		assert.equal(spotRoute.parse(typed.split("/")), undefined, typed);
});
