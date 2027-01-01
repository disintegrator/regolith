import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import type { ServerResponse } from "node:http";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { httpsAggregate } from "../source/transport.ts";
import { fixture, revision, token } from "./transport-fixture.ts";

const window = { from: epochOf(60_000), to: epochOf(960_000) };
const signal = new AbortController().signal;
const counts = Array.from({ length: 15 }, (_, i) => i);
const body = JSON.stringify(counts);
const unavailable = { message: "Aggregate unavailable." };

it("accepts only a canonical HTTPS origin, revision and single bearer credential", () => {
	const config = { origin: "https://127.0.0.1", revision, token };
	for (const override of [
		...[
			"http://127.0.0.1",
			"https://id:secret@127.0.0.1",
			"https://127.0.0.1/",
			"https://127.0.0.1?x",
			"https://127.0.0.1#x",
			"https://127.0.0.1:0",
			"https://127.0.0.1/../",
		].map((origin) => ({ origin })),
		{ revision: "" },
		{ revision: "private\r\nHeader: x" },
		{ token: "" },
		{ token: "private\n" },
		{ token: "x".repeat(4097) },
		{ path: "/override" },
		{ ca: "override" },
	])
		assert.throws(() => httpsAggregate({ ...config, ...override }), { message: "Invalid aggregate configuration." });
});

it("refuses to construct a request while an HTTP tracer can observe its contents", async (t) => {
	const { read, calls } = await fixture(t, (reply) => reply.end(body));
	const tracing = channel("http.client.request.created");
	let traced = false;
	const observe = () => {
		traced = true;
	};
	tracing.subscribe(observe);
	try {
		await assert.rejects(read(window, signal), unavailable);
		assert.equal(calls.length, 0);
		assert.equal(traced, false);
	} finally {
		tracing.unsubscribe(observe);
	}
});

it("only the injected transport trusts the loopback certificate", async (t) => {
	const { read, calls, config, transport } = await fixture(t, (reply) => reply.end(body));
	assert.throws(() => transport({ ...config, origin: "https://example.invalid" }), {
		message: "Invalid aggregate configuration.",
	});
	await assert.rejects(httpsAggregate(config)(window, signal), unavailable);
	assert.equal(calls.length, 0);
	assert.deepEqual(await read(window, signal), counts);
	await assert.rejects(httpsAggregate(config)(window, signal), unavailable);
	assert.equal(calls.length, 1);
});

it("pins the original destination, operation, revision and authorization; only the window varies", async (t) => {
	const { read, calls, config } = await fixture(t, (reply) => {
		reply.write(body.slice(0, 5));
		reply.end(body.slice(5).padEnd(1019));
	});
	Object.assign(config, { origin: "https://127.0.0.1:1", token: "changed", revision: "changed" });
	await assert.rejects(read({ ...window, from: epochOf(0) }, signal), unavailable);
	await assert.rejects(read(window, AbortSignal.abort()));
	assert.deepEqual(await read(window, signal), counts);
	assert.equal(calls.length, 1);
	const [call] = calls;
	assert.equal(call!.method, "GET");
	assert.equal(call!.url, "/v1/event-count?service=sample&region=all&from=60000&to=960000");
	assert.equal(call!.headers.authorization, `Bearer ${token}`);
	assert.equal(call!.headers["x-source-revision"], revision);
	assert.equal(call!.headers["accept-encoding"], "identity");
});

const invalid: Record<string, (reply: ServerResponse) => void> = {
	redirect: (reply) => reply.writeHead(307, { location: "/private" }).end(body),
	error: (reply) => reply.writeHead(503).end("private"),
	compressed: (reply) => reply.setHeader("Content-Encoding", "gzip").end(body),
	media: (reply) => reply.setHeader("Content-Type", "text/plain").end(body),
	missing: (reply) => {
		reply.removeHeader("X-Source-Revision");
		reply.end(body);
	},
	changed: (reply) => reply.setHeader("X-Source-Revision", "changed").end(body),
	duplicate: (reply) => reply.setHeader("X-Source-Revision", [revision, revision]).end(body),
	headers: (reply) => reply.setHeader("X-Fill", "x".repeat(4096)).end(body),
	declared: (reply) => {
		reply.setHeader("Content-Length", "1025");
		reply.flushHeaders();
	},
	streamed: (reply) => {
		reply.write(body.padEnd(1024));
		reply.write(" ");
	},
	rounded: (reply) => reply.end(body.replace("[0,", "[1e-999,")),
	malformed: (reply) => reply.end("[1,2,"),
	extra: (reply) => reply.end(JSON.stringify({ counts, secret: "private" })),
	truncated: (reply) => reply.destroy(),
};
for (const [kind, respond] of Object.entries(invalid)) {
	it(`refuses ${kind} reply without retry or exposing details`, async (t) => {
		const { read, calls } = await fixture(t, respond);
		await assert.rejects(read(window, signal), unavailable);
		assert.equal(calls.length, 1);
	});
}

for (const trigger of ["timeout", "cancellation"]) {
	it(`destroys a stalled connection on ${trigger}`, async (t) => {
		const started = Promise.withResolvers<void>();
		const closed = Promise.withResolvers<void>();
		const { read, calls } = await fixture(t, (reply) => {
			reply.once("close", () => closed.resolve());
			reply.write("[");
			started.resolve();
		});
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const controller = new AbortController();
		const result = read(window, controller.signal);
		await started.promise;
		if (trigger === "timeout") t.mock.timers.tick(2000);
		else controller.abort(new Error("private"));
		await assert.rejects(
			result,
			trigger === "timeout" ? unavailable : { name: "AbortError", message: "Read aborted" },
		);
		await closed.promise;
		assert.equal(calls.length, 1);
	});
}
