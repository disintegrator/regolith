import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { limits, readAggregate } from "../source/aggregate.ts";

const window = { from: epochOf(0), to: epochOf(900_000) };
const signal = new AbortController().signal;
const counts = Array.from({ length: 15 }, (_, i) => (i === 14 ? 1_000_000 : i));
const bytes = (text: string) => new TextEncoder().encode(text);
const rejected = /Aggregate unavailable/;

it("returns stable minute totals even where two windows overlap", async () => {
	const result = await readAggregate(window, signal);
	assert.equal(result.length, 15);
	assert.deepEqual(result.slice(0, 3), [100, 117, 134]);
	assert.deepEqual(await readAggregate(window, signal), result);
	const next = await readAggregate({ from: epochOf(60_000), to: epochOf(960_000) }, signal);
	assert.deepEqual(next.slice(0, -1), result.slice(1));
});

it("never opens for invalid, unaligned or widened requests", async () => {
	let calls = 0;
	for (const input of [
		{ ...window, to: epochOf(960_000) },
		{ ...window, to: epochOf(840_000) },
		{ from: epochOf(1), to: epochOf(900_001) },
		{ ...window, groupBy: "region" },
	]) {
		await assert.rejects(
			readAggregate(input, signal, () => {
				calls++;
				return async () => null;
			}),
			rejected,
		);
	}
	assert.equal(calls, 0);
});

it("binds only the fixed scope and accepts exactly the byte ceiling in one-byte fragments", async () => {
	const body = bytes(JSON.stringify(counts).padEnd(1024));
	let at = 0;
	let request;
	const result = await readAggregate(window, signal, (input) => {
		request = input;
		return async () => (at === body.length ? null : body.subarray(at, ++at));
	});
	assert.deepEqual(request, {
		...window,
		source: "local.v1",
		operation: "event-count.v1",
		service: "sample",
		region: "all",
		stepMs: 60_000,
	});
	assert.deepEqual(result, counts);
});

it("stops on the first oversized, cumulative overflow or empty chunk without pulling again", async () => {
	for (const chunks of [
		[new Uint8Array(1025)],
		[bytes(JSON.stringify(counts).padEnd(1024)), bytes(" ")],
		[new Uint8Array()],
	]) {
		let pulls = 0;
		let closed = false;
		await assert.rejects(
			readAggregate(window, signal, (_, attempt) => {
				attempt.addEventListener("abort", () => {
					closed = true;
				});
				return async () => chunks[pulls++] ?? null;
			}),
			rejected,
		);
		assert.equal(pulls, chunks.length);
		assert.ok(closed);
	}
});

it("rejects malformed UTF-8, incomplete JSON, envelopes, extra buckets and invalid counts", async () => {
	for (const body of [
		new Uint8Array([255]),
		bytes("["),
		...[
			{ counts, secret: "private" },
			counts.slice(1),
			[...counts, 0],
			...[-1, 1_000_001, 0.5, "1", null, true, {}].map((value) => [value, ...counts.slice(1)]),
		].map((value) => bytes(JSON.stringify(value))),
	]) {
		const chunks = [body];
		await assert.rejects(
			readAggregate(window, signal, () => async () => chunks.shift() ?? null),
			rejected,
		);
	}
});

it("does not retry or expose transport failures, even after a complete-looking prefix", async () => {
	let calls = 0;
	await assert.rejects(
		readAggregate(window, signal, () => {
			calls++;
			const chunks = [bytes(JSON.stringify(counts))];
			return async () => {
				const chunk = chunks.shift();
				if (!chunk) throw new Error("private");
				return chunk;
			};
		}),
		{ message: "Aggregate unavailable." },
	);
	assert.equal(calls, 1);
});

it("does not dispatch a cancelled read", async () => {
	let calls = 0;
	await assert.rejects(
		readAggregate(window, AbortSignal.abort(), () => {
			calls++;
			return async () => null;
		}),
	);
	assert.equal(calls, 0);
});

for (const reason of ["timeout", "cancellation"]) {
	it(`interrupts a stalled pull on ${reason} even when the transport ignores abort`, async (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const controller = new AbortController();
		const started = Promise.withResolvers<AbortSignal>();
		const pending = readAggregate(window, controller.signal, (_, attempt) => () => {
			started.resolve(attempt);
			return new Promise(() => {});
		});
		const attempt = await started.promise;
		assert.equal(attempt.aborted, false);
		if (reason === "timeout") t.mock.timers.tick(limits.timeoutMs);
		else controller.abort(new Error("private"));
		await assert.rejects(pending, reason === "timeout" ? rejected : /abort/i);
		assert.ok(attempt.aborted);
	});
}

it("rejects late bytes even if the event loop has not delivered the timer", async (t) => {
	let elapsed = 0;
	t.mock.method(performance, "now", () => elapsed);
	let pulls = 0;
	await assert.rejects(
		readAggregate(window, signal, () => async () => {
			pulls++;
			elapsed += limits.timeoutMs;
			return pulls === 1 ? bytes(JSON.stringify(counts)) : null;
		}),
		rejected,
	);
	assert.equal(pulls, 1);
});
