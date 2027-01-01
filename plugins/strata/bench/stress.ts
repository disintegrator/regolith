// Scheduled readers at the post-authorization preview boundary. No remote connection or UI.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { checkout, signalIds } from "../checkout.ts";
import { seriesOf } from "../columns.ts";
import type { Poll } from "../contract.ts";
import type { Frames } from "../model.ts";
import { validatePublication } from "../planner.ts";
import { Previews } from "../previews.ts";
import { denseBoard, epoch } from "./fixture.ts";
import { summary } from "./summary.ts";

const polls = Number(process.argv[2] ?? 4);
const mode = process.argv[3] ?? "stagger";
const readers = Number(process.argv[4] ?? 100);
assert.ok(Number.isInteger(polls) && polls >= 1 && polls <= 360, "Expected 1..360 polls");
assert.ok(["stagger", "burst", "disjoint"].includes(mode), "Expected stagger, burst or disjoint");
assert.ok(Number.isInteger(readers) && readers >= 1 && readers <= 256, "Expected 1..256 readers");
const clients = Array.from({ length: readers }, (_, i) => `reader-${i}`);
const cache = new Previews();
const known = new Map<string, { id: string; to: number }>();
const period = 10_000;
const step = 30_000;
const deadline = 1_000;
const ids = signalIds(64);
const times: number[] = [];
const changedMs: number[] = [];
const unchangedBytes: number[] = [];
let bytes = 0;
let refused = 0;
let incomplete = 0;
let late = 0;
let timeouts = 0;
let batches = 0;
let lastTo = 0;

// Regression: an expanded publication of the same measurements must still honor the byte ceiling.
const dense = denseBoard();
const { blocks: _, ...other } = checkout(dense, false);
const expanded = {
	definition: { scope: dense.scope, panels: dense.panels, links: dense.links },
	frames: { ...other, series: seriesOf({ ...other, blocks: _ }) },
};
const refusal = validatePublication(expanded);
assert.match(refusal ?? "", /512 KiB/);
console.log({ expandedBytes: Buffer.byteLength(JSON.stringify(expanded)), refusal });

function complete(frames: Frames, to: number) {
	const lines = seriesOf(frames);
	return (
		!frames.truncated &&
		frames.version === `signals-${to}-1` &&
		frames.coverage.from === to - 720 * step &&
		frames.coverage.to === to &&
		lines.length === ids.length &&
		lines.every(
			(line, i) =>
				line.id === ids[i] &&
				line.stepMs === step &&
				line.samples.length === 720 &&
				line.samples.every((s, j) => s.value !== null && s.at + line.offsetMs === to - (720 - j) * step),
		)
	);
}

const cpu = process.cpuUsage();
const rss = process.memoryUsage().rss;
const start = performance.now();
for (let i = 0; i < polls; i++) {
	const now = epoch + i * period;
	const to = Math.floor(now / step) * step;
	const definition = denseBoard(to);
	let gate: Promise<void> | undefined;
	const poll = async (actor: string, j: number) => {
		const offset = mode === "stagger" ? Math.floor((period * j) / readers) : 0;
		const due = start + i * period + offset;
		const until = due - performance.now();
		if (until > 0) await delay(until);
		if (performance.now() >= due + deadline) {
			timeouts++;
			return;
		}
		await delay(25);
		// One shared source delay per completed step. A disjoint burst has independent queries.
		if (to !== lastTo || mode === "disjoint") {
			if (!gate || mode === "disjoint") {
				gate = delay(200);
				batches++;
			}
			await gate;
		}
		const resolved =
			mode === "disjoint" ? { ...definition, scope: { ...definition.scope, service: actor } } : definition;
		const signal = AbortSignal.timeout(deadline);
		const snapshot = await cache
			.read({ board: "shared", actor, base: 1, revision: 1, definition: resolved }, now + offset, signal)
			.catch(() => undefined);
		if (!snapshot) {
			if (signal.aborted) timeouts++;
			else refused++;
			return;
		}
		const prior = known.get(actor);
		const wire = JSON.stringify({ id: snapshot.id, snapshot: prior?.id === snapshot.id ? null : snapshot });
		const size = Buffer.byteLength(wire);
		bytes += size;
		await delay(25);
		const result: Poll = JSON.parse(wire);
		const valid = result.snapshot
			? complete(result.snapshot.frames, to) && result.snapshot.definition.scope.service === resolved.scope.service
			: prior?.id === result.id && prior.to === to;
		const elapsed = performance.now() - due;
		if (!valid) incomplete++;
		else if (elapsed > deadline) late++;
		else {
			times.push(elapsed);
			if (result.snapshot) changedMs.push(elapsed);
			else unchangedBytes.push(size);
			known.set(actor, { id: snapshot.id, to });
		}
	};
	await Promise.all(clients.map(poll));
	lastTo = to;
	if (i === 0 || (i + 1) % 6 === 0 || i === polls - 1)
		console.log({
			poll: i + 1,
			rss: process.memoryUsage().rss,
			heap: process.memoryUsage().heapUsed,
			entries: cache.stats().entries,
		});
}
const usage = process.cpuUsage(cpu);
const misses = refused + late + timeouts + incomplete;
assert.equal(times.length + misses, clients.length * polls);
const cpuMs = (usage.user + usage.system) / 1000;
console.log({
	mode,
	polls,
	readers,
	ms: summary(times),
	changedMs: summary(changedMs),
	unchangedBytes: summary(unchangedBytes),
	misses,
	refused,
	late,
	timeouts,
	incomplete,
	bytes,
	batches,
	cache: cache.stats(),
	elapsed: performance.now() - start,
	cpuMs,
	cpuPerSuccessMs: times.length ? cpuMs / times.length : null,
	rss,
	peakRSS: process.resourceUsage().maxRSS * 1024,
});
