import assert from "node:assert/strict";
import { it } from "node:test";
import { changePanel, definitionOf, differences, fields } from "../authoring.ts";
import { CHECKOUT_LENGTH, demo } from "../checkout.ts";
import { validateDefinition } from "../planner.ts";
import { templateOf } from "../promotion-template.ts";

it("patches panels by identity through reordering; copies start unlinked, removals leave no dangling links", () => {
	const { definition } = demo();
	const moved = changePanel(definition, "trend", "down");
	const edited = changePanel(moved, "trend", (p) => ({ ...p, title: "P99", width: "half", collapsed: true }));
	assert.deepEqual(
		edited.panels.map((p) => p.id),
		["trace", "trend", "logs"],
	);
	assert.equal(edited.panels[1]?.title, "P99");
	assert.deepEqual(edited.links, definition.links);
	assert.deepEqual(
		differences(definition, { ...definition, ...edited }).map((row) => row.key),
		["panel/trend", "panel/trace"],
	);
	const copy = changePanel(edited, "trend", "duplicate");
	assert.equal(copy.panels.length, 4);
	assert.equal(copy.links.length, 3);
	assert.equal(validateDefinition({ ...definition, ...copy }), undefined);
	const removed = changePanel(copy, "trend", "remove");
	assert.deepEqual(removed.links, [{ from: "trace", to: "logs", by: "trace" }]);
	assert.equal(validateDefinition({ ...definition, ...removed }), undefined);
	assert.deepEqual(definition, demo().definition);
});

it("round-trips the UTC scope and distinguishes fixed and flexible windows", () => {
	const { definition } = demo();
	const draft = fields(definition);
	assert.deepEqual(definitionOf(draft), definition);
	const from = "2026-11-22T00:00:00Z";
	const shifted = definitionOf({ ...draft, from })!;
	assert.equal(shifted.scope.window.to, Date.parse(from) + CHECKOUT_LENGTH);
	const flexible = definitionOf({
		...draft,
		from,
		template: "signals.v1",
		to: "2026-11-22T00:10:00Z",
		step: "30000",
	})!;
	assert.equal(flexible.scope.stepMs, 30000);
	assert.equal(validateDefinition(flexible), undefined);
	assert.equal(definitionOf({ ...draft, from: "2026-02-31T00:00:00Z" }), undefined);
	assert.equal(definitionOf({ ...draft, from: "2026-11-22T00:00:00" }), undefined);
});

it("promotes only a synthetic template, replacing source identifiers, captions and scope and omitting discussion", () => {
	const { definition } = demo();
	const source = {
		...definition,
		scope: { ...definition.scope, service: "private-service", region: "private-region" },
		panels: definition.panels.map((p) => ({
			...p,
			title: "private-caption",
			description: "private-note",
			id: `private-${p.id}`,
		})),
		links: definition.links.map((link) => ({ ...link, from: `private-${link.from}`, to: `private-${link.to}` })),
	};
	const template = templateOf(source, (p) => p.kind)!;
	assert.equal(validateDefinition(template), undefined);
	assert.deepEqual(Object.keys(template).sort(), ["binding", "links", "panels", "scope"]);
	assert.doesNotMatch(JSON.stringify(template), /private-/);
	assert.deepEqual(template.links[0], { from: "panel-1", to: "panel-2", by: "interval" });
	const opted = templateOf(source, (p) => p.title)!;
	assert.equal(opted.panels[0]?.title, "private-caption");
	assert.doesNotMatch(JSON.stringify(opted), /private-note/);
	assert.equal(
		templateOf({ scope: definition.scope, panels: [], links: [] }, (p) => p.title),
		undefined,
	);
});

it("keeps the signal count through edits, review and promotion without carrying it onto the fixed source", () => {
	const { definition } = demo();
	const wide = definitionOf({
		...fields(definition),
		service: "private-service",
		template: "signals.v1",
		streams: 8,
	})!;
	const draft = fields(wide);
	assert.deepEqual(definitionOf({ ...draft, region: "new-region" })?.binding, wide.binding);
	assert.deepEqual(definitionOf({ ...draft, template: "checkout.v1" })?.binding, definition.binding);
	const narrower = definitionOf({ ...draft, streams: 4 })!;
	assert.deepEqual(differences(wide, narrower), [
		{ key: "binding", current: "signals.v1 × 8", draft: "signals.v1 × 4" },
	]);
	const template = templateOf(wide, (p) => p.kind)!;
	assert.deepEqual(template.binding, { source: "synthetic", template: "signals.v1", streams: 8 });
	assert.deepEqual(template.scope, definition.scope);
	assert.equal(validateDefinition(template), undefined);
});
