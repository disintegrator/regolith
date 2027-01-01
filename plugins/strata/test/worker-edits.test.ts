import assert from "node:assert/strict";
import { it } from "node:test";
import { checkValue, epochOf } from "@earendil-works/pi-roam/v1";
import { demo } from "../checkout.ts";
import { edited, EditResult, replacing } from "../worker-edits.ts";

const { definition } = demo();
const conflict = { applied: false, revision: 2, definition };

it("bounds conflict keys without returning proposed text, even before server date validation", () => {
	const proposed = {
		...definition,
		scope: { ...definition.scope, window: { ...definition.scope.window, from: epochOf(Number.MAX_SAFE_INTEGER) } },
		panels: Array.from({ length: 60 }, (_, i) => ({ ...definition.panels[0], id: `new-${i}`, title: "draft text" })),
	};
	const receipt = edited(conflict, proposed);
	assert.equal(checkValue(EditResult, receipt), undefined);
	assert.ok(receipt.diff?.more);
	assert.equal(receipt.diff.keys.length, 32);
	assert.equal(receipt.diff.keys[0], "scope");
	assert.doesNotMatch(JSON.stringify(receipt), /draft text/);
});

it("does not recreate a missing panel and distinguishes an already-applied replacement from a new change", () => {
	const missing = { ...definition.panels[1], id: "gone" };
	assert.equal(replacing(definition, missing), undefined);
	assert.deepEqual(edited(conflict, missing).diff, { keys: ["panel/gone"], more: false });
	assert.deepEqual(edited(conflict, definition.panels[1]).diff, { keys: [], more: false });
	const replacement = { id: "trend", title: "Changed", kind: "plot", input: "series" } as const;
	assert.deepEqual(replacing(definition, replacement)?.panels[0], replacement);
	assert.ok("threshold" in definition.panels[0]);
});
