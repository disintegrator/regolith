// A message's place in the address: what is written is read back, and anything else typed there is refused.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChannelId } from "../contract.ts";
import { paneRoute, spotRoute } from "../spot-route.ts";

it("reads back what it writes", () => {
	for (const spot of [undefined, { root: 7, n: 7 }, { root: 7, n: 41 }])
		assert.deepEqual(spotRoute.parse(spotRoute.format(spot)), { value: spot, inner: [] });
	const beside = { channel: "c1" as ChannelId, root: 7, n: 41 };
	assert.deepEqual(paneRoute.parse(paneRoute.format(beside)), { value: beside, inner: [] });
});

it("refuses what names no message", () => {
	for (const typed of ["7", "7/x", "0/1", "07/8", "7/8.5", "7/-8", "9/7", "7/8/9", "/8"])
		for (const refused of [spotRoute.parse(typed.split("/")), paneRoute.parse(["c1", ...typed.split("/")])])
			assert.equal(refused, undefined, typed);
	assert.equal(paneRoute.parse(["c1"]), undefined);
});
