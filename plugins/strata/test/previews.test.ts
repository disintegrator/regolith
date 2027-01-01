import assert from "node:assert/strict";
import { it } from "node:test";
import { demo } from "../checkout.ts";
import { Previews } from "../previews.ts";

const plan = { board: "board", actor: "reader", base: 1, revision: 1, definition: demo().definition };
const now = Date.UTC(2026, 11, 9);

it("shares only identical reads on one board and does not authorize a cancelled waiter", async () => {
	const cache = new Previews();
	const abort = new AbortController();
	const first = cache.read(plan, now, abort.signal);
	const joined = cache.read({ ...plan, actor: "peer" }, now);
	abort.abort();
	await assert.rejects(first, { name: "AbortError" });
	const data = await joined;
	assert.ok(Object.isFrozen(data.frames.series[0]?.samples[0]));
	assert.ok(Object.isFrozen(data.definition.scope));
	assert.ok(!Object.isFrozen(plan.definition));
	assert.equal(cache.stats().calls, 1);
	assert.equal(cache.stats().joins, 1);
	assert.equal(cache.lookup(plan.board, plan.actor, data.id, now), undefined);
	assert.equal(cache.lookup(plan.board, "peer", data.id, now)?.snapshot.id, data.id);
	assert.equal((await cache.read(plan, now)).id, data.id);
	assert.equal(cache.stats().hits, 1);
	for (const change of [
		{ board: "other" },
		{ revision: 2 },
		{ original: "old" },
		{ definition: { ...plan.definition, scope: { ...plan.definition.scope, region: "other" } } },
	]) {
		assert.notEqual((await cache.read({ ...plan, ...change }, now)).id, data.id);
	}
	assert.equal(cache.stats().calls, 5);
	cache.clear(plan.board);
	assert.equal(cache.stats().entries, 1);
	assert.equal(cache.lookup(plan.board, "peer", data.id, now), undefined);
});

it("skips abandoned work and caps simultaneous and repeated reads", async () => {
	const cache = new Previews();
	const abort = new AbortController();
	const abandoned = cache.read(plan, now, abort.signal);
	abort.abort();
	await assert.rejects(abandoned, { name: "AbortError" });
	assert.equal(cache.stats().calls, 0);
	const results = await Promise.allSettled(
		Array.from({ length: 9 }, (_, i) => cache.read({ ...plan, base: i + 1 }, now)),
	);
	assert.equal(results.filter((r) => r.status === "fulfilled").length, 8);
	assert.equal(cache.stats().peak, 8);
	assert.equal(cache.stats().active, 0);
	for (let i = 9; i <= 63; i++) await cache.read({ ...plan, base: i }, now);
	await assert.rejects(cache.read({ ...plan, base: 64 }, now), /preview limit/);
	await cache.read({ ...plan, base: 64 }, now + 10000);
	assert.equal(cache.stats().entries, 64);
	assert.ok(cache.stats().bytes <= 16 * 1024 * 1024);
});
