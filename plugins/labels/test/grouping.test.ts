import assert from "node:assert/strict";
import { it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type Label, SessionLabels } from "../contract.ts";
import { groupByLabel, labelIdsOf } from "../grouping.ts";
import { dotRules } from "../row-dots.ts";

const bug: Label = { id: "bugbugbu", name: "Bug", color: "rose", icon: "bug" };
const ship: Label = { id: "shipship", name: 'Ship "it"', color: "green", icon: null };
const labels = [bug, ship];

const session = (name: string, ...of: readonly string[]) => ({
	row: ids.workspace(name),
	marks: { [SessionLabels.name]: of.join(",") },
});

it("reads no labels from a session never labelled", () => {
	assert.deepEqual(labelIdsOf({}), []);
	assert.deepEqual(labelIdsOf(session("a").marks), []);
});

it("lists a session under each of its labels, and leaves out a label without sessions", () => {
	const both = session("both", ship.id, bug.id);
	const one = session("one", ship.id);
	assert.deepEqual(groupByLabel(labels, [both, one]), [
		{ label: bug, rows: [both] },
		{ label: ship, rows: [both, one] },
	]);
	assert.deepEqual(groupByLabel(labels, [one]), [{ label: ship, rows: [one] }]);
});

it("ignores a label deleted since", () => {
	const row = session("a", "gonegone");
	assert.deepEqual(groupByLabel(labels, [row]), []);
	assert.equal(
		dotRules([row], labels, (names) => names),
		"",
	);
});

it("draws a dot per label, its words safe in a style sheet", () => {
	const rules = dotRules([session("a", bug.id, ship.id)], labels, (names) => `Labels: ${names}`);
	assert.equal(rules.match(/radial-gradient/g)?.length, 2);
	assert.ok(rules.includes('"Labels: Bug, Ship \\22 it\\22 "'), rules);
});
