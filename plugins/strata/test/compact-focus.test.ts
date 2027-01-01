import assert from "node:assert/strict";
import { it } from "node:test";
import { checkValue, epochOf } from "@earendil-works/pi-roam/v1";
import { compactFocus, expansion, openRoots } from "../inspection.ts";
import { Focus, type Span } from "../model.ts";

const node = (id: string, parent?: string): Span => ({
	id,
	...(parent && { parent }),
	name: id,
	traceId: "t",
	start: epochOf(1),
	durationMs: 1,
	status: "ok",
});

it("keeps a 2,000-span leaf addressable without changing the current view or its other selections", () => {
	const spans = Array.from({ length: 2_000 }, (_, i) => node(`s${i}`, i ? `s${i - 1}` : undefined));
	const selection = { span: "s1999", rows: ["log"], series: "signal" };
	const zoom = { from: epochOf(1), to: epochOf(2) };
	const base = { selection, panel: "trace", zoom };
	const full = { ...base, expanded: expansion(base, spans) };
	const compact = compactFocus(full, spans);
	assert.equal(full.expanded.length, 1999);
	assert.deepEqual(compact, base);
	assert.equal(checkValue(Focus, compact), undefined);
	assert.deepEqual(expansion(compact, spans), full.expanded);
	assert.equal(compactFocus(compact, spans), compact);
});

it("does not reopen an unrelated folded root or forget an independent expansion", () => {
	const spans = Array.from({ length: 151 }, (_, i) => node(`s${i}`, i ? `s${i - 1}` : undefined));
	spans.push(node("side"), node("branch", "side"), node("twig", "branch"), node("other"), node("leaf", "other"));
	const selection = { span: "s150" };
	for (const independent of [[], ["side", "branch"], ["other"]]) {
		const expanded = expansion({ selection, expanded: independent }, spans);
		const compact = compactFocus({ selection, expanded }, spans);
		assert.deepEqual(compact.expanded, independent);
		assert.deepEqual(expansion(compact, spans), expanded);
	}
});

it("omits exact defaults only when necessary and leaves more than 100 independent folds over the limit", () => {
	const spans = Array.from({ length: 102 }, (_, i) => [node(`r${i}`), node(`c${i}`, `r${i}`)]).flat();
	const defaults = openRoots(spans);
	const selection = { interval: { from: epochOf(1), to: epochOf(2) } };
	const unchanged = { selection, expanded: defaults.slice(0, 100) };
	assert.equal(compactFocus(unchanged, spans), unchanged);
	assert.deepEqual(compactFocus({ selection, expanded: defaults.toReversed() }, spans), { selection });
	const manual = { selection, expanded: defaults.slice(0, 101) };
	const tooLarge = compactFocus(manual, spans);
	assert.deepEqual(tooLarge, manual);
	assert.ok(checkValue(Focus, tooLarge));
});
