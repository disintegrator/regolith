import assert from "node:assert/strict";
import { it } from "node:test";
import { changePanel, definitionOf, differences, fields, panelField } from "../authoring.ts";
import { CHECKOUT_LENGTH, demo } from "../checkout.ts";
import type { Definition } from "../model.ts";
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
	const opted = templateOf(source, (p) => p.kind, true)!;
	assert.equal(opted.panels[0]?.title, "private-caption");
	assert.doesNotMatch(JSON.stringify(opted), /private-note/);
	assert.equal(
		templateOf({ scope: definition.scope, panels: [], links: [] }, (p) => p.kind),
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

function composed(): Definition {
	const { definition } = demo();
	return {
		...definition,
		binding: { source: "synthetic", template: "signals.v1", streams: 4 },
		groups: [
			{ id: "private-root", title: "Root caption", layout: "column" },
			{ id: "private-leaf", title: "Leaf caption", layout: "grid", parent: "private-root" },
		],
		transforms: [
			{ id: "private-delta", label: "Change caption", operation: "difference", left: "current", right: "previous" },
			{ id: "private-total", label: "Total caption", operation: "sum", left: "private-delta", right: "series-3" },
		],
		panels: definition.panels.map((p) =>
			p.kind === "plot"
				? { ...p, series: ["current", "private-total"], group: "private-leaf" }
				: { ...p, group: "private-root" },
		),
	};
}

it("keeps dependency order and IDs through edits and compares concurrent group, transform and panel changes", () => {
	const source = composed();
	const draft = fields(source);
	assert.equal(validateDefinition(source), undefined);
	assert.deepEqual(definitionOf(draft), source);
	const edit = definitionOf({ ...draft, ...changePanel(draft, "trend", "down"), region: "other" })!;
	assert.deepEqual(edit.groups, source.groups);
	assert.deepEqual(edit.transforms, source.transforms);
	assert.deepEqual(edit.panels[1], source.panels[0]);
	const concurrent = composed();
	concurrent.groups![1]!.layout = "row";
	concurrent.transforms![1]!.right = "series-4";
	concurrent.panels[0]!.group = "private-root";
	assert.deepEqual(
		differences(concurrent, source).map((row) => row.key),
		["group/private-leaf", "transform/private-total", "panel/trend"],
	);
});

it("remaps group parents, transform inputs and panel series while keeping only approved captions", () => {
	const source = composed();
	const template = templateOf(source, (p) => p.kind)!;
	assert.equal(validateDefinition(template), undefined);
	assert.doesNotMatch(JSON.stringify(template), /private-|caption/);
	assert.deepEqual(template.groups, [
		{ id: "group-1", title: "group-1", layout: "column" },
		{ id: "group-2", title: "group-2", layout: "grid", parent: "group-1" },
	]);
	assert.equal(template.panels[0]?.group, "group-2");
	const plot = template.panels[0]!;
	assert.ok(plot.kind === "plot");
	assert.deepEqual(plot.series, ["current", "transform-2"]);
	assert.deepEqual(template.transforms, [
		{ id: "transform-1", label: "transform-1", operation: "difference", left: "current", right: "previous" },
		{ id: "transform-2", label: "transform-2", operation: "sum", left: "transform-1", right: "series-3" },
	]);
	const opted = templateOf(source, (p) => p.kind, true)!;
	assert.equal(opted.groups?.[1]?.title, "Leaf caption");
	assert.equal(opted.transforms?.[0]?.label, "Change caption");
	assert.doesNotMatch(JSON.stringify(opted), /private-/);
	assert.deepEqual(
		templateOf(source, (p) => p.kind),
		template,
	);
});

it("refuses unknown or forward references instead of passing through private IDs", () => {
	const source = composed();
	assert.equal(
		templateOf({ ...source, groups: source.groups!.toReversed() }, (p) => p.kind),
		undefined,
	);
	assert.equal(
		templateOf({ ...source, transforms: source.transforms!.toReversed() }, (p) => p.kind),
		undefined,
	);
	assert.equal(
		templateOf({ ...source, transforms: undefined }, (p) => p.kind, true),
		undefined,
	);
});

it("edits only the panel description and group, preserving layout and never promoting the explanation", () => {
	const source = composed();
	const draft = fields(source);
	const description = "a".repeat(400);
	const edited = definitionOf({
		...draft,
		...changePanel(draft, "trend", (p) =>
			panelField(panelField(p, "group", "private-root"), "description", description),
		),
	})!;
	assert.equal(validateDefinition(edited), undefined);
	assert.deepEqual(edited, {
		...source,
		panels: source.panels.with(0, { ...source.panels[0]!, group: "private-root", description }),
	});
	assert.deepEqual(
		differences(source, edited).map((row) => row.key),
		["panel/trend"],
	);
	for (const captions of [false, true]) {
		const template = templateOf(edited, (p) => p.kind, captions)!;
		assert.equal(template.panels[0]?.group, "group-1");
		assert.ok(!("description" in template.panels[0]!));
		assert.doesNotMatch(JSON.stringify(template), new RegExp(description));
	}
	const plot = edited.panels[0]!;
	const cleared = panelField(panelField(plot, "group", ""), "description", "");
	assert.ok(!("group" in cleared));
	assert.ok(!("description" in cleared));
	assert.equal(plot.description, description);
	assert.ok(
		validateDefinition({ ...edited, panels: edited.panels.with(0, { ...plot, description: `${description}!` }) }),
	);
});
