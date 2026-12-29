// The rule for where a run stands, line by line (SPEC.md, "Where a run stands").
import assert from "node:assert/strict";
import { it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { ToldFacts } from "../own.ts";
import { type Known, standOf } from "../standing.ts";

const at = ids.epochMs;
const FACTS: ToldFacts = { active: false, wakeAt: null, open: [], at: at(20), incarnation: "i", told: 1 };
const stand = (summary: Partial<Known["summary"]>, facts: Partial<ToldFacts> | null = {}, open = 0) =>
	standOf(
		{
			summary: { run: "idle", busy: 0, answeredAt: at(10), ...summary },
			facts: facts === null ? null : { ...FACTS, ...facts },
		},
		open,
	);

it("is at work until its worker told anything", () => assert.equal(stand({}, null), "working"));
it("needs someone while a question is open and nobody works, a parked call's too", () => {
	assert.equal(stand({}, {}, 1), "needs-you");
	assert.equal(stand({ run: "busy", busy: 1 }, {}, 1), "needs-you");
	assert.equal(stand({ run: "busy", busy: 1 }, { active: true }, 1), "working");
});
it("failed or stopped, though its worker still told it was active", () => {
	assert.equal(stand({ run: "failed" }, { active: true }), "failed");
	assert.equal(stand({ run: "stopped" }), "stopped");
	assert.equal(stand({ run: "stopped", busy: 1 }), "working", "a helper goes on");
});
it("is at work while anyone runs, a task can run or a wake is set", () => {
	assert.equal(stand({ busy: 1 }), "working");
	assert.equal(stand({}, { active: true }), "working");
	assert.equal(stand({}, { wakeAt: at(99) }), "working");
});
it("is at work while the facts are older than the answer, and quiet after that", () => {
	assert.equal(stand({ answeredAt: at(21) }), "working");
	assert.equal(stand({}), "quiet");
});
