// Server only. A single synthetic total for each minute, in order. No source choice or query language.
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { refusal, runRoam } from "../../../shared/roam.ts";
import type { Interval } from "../model.ts";
import { limits } from "./limits.ts";

export { limits };

const minute = Schema.Int.check(
	Schema.isBetween({ minimum: 0, maximum: 8_640_000_000_000_000 }),
	Schema.isMultipleOf(limits.stepMs),
);
const decodeWindow = Schema.decodeUnknownEffect(Schema.Struct({ from: minute, to: minute }), {
	onExcessProperty: "error",
});
const count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }));
// Require unsigned decimal tokens before JSON conversion can silently round fractions or underflow.
const decimalJson = Schema.decodeUnknownEffect(Schema.String.check(Schema.isPattern(/^[0-9,[\] \t\r\n]+$/)));
const decodeCounts = Schema.decodeUnknownEffect(
	Schema.fromJsonString(Schema.Array(count).check(Schema.isBetweenLength(limits.buckets, limits.buckets))),
);

const scope = {
	source: limits.source,
	operation: limits.operation,
	service: "sample",
	region: "all",
	stepMs: limits.stepMs,
} as const;
type Request = typeof scope & { readonly from: number; readonly to: number };
// Pull only: no queued chunks. null ends the reply; the signal ends the attempt.
type Pull = (request: Request, signal: AbortSignal) => () => Promise<Uint8Array | null>;
// HTTPS feeds each network chunk directly to the same byte counter, without an intermediate queue.
export type StreamTransport = {
	stream(
		window: Pick<Request, "from" | "to">,
		signal: AbortSignal,
		accept: (chunk: Uint8Array) => void,
	): Promise<void>;
};
type Transport = Pull | StreamTransport;
class Source extends Context.Service<Source, Transport>()("regolith/strata/source/Aggregate") {}

const local: Pull = ({ from, to, stepMs }) => {
	let at = from;
	const encoder = new TextEncoder();
	return async () => {
		if (at === to) return null;
		const total = 100 + (((at / stepMs) * 17) % 53);
		const chunk = `${at === from ? "[" : ","}${total}${at + stepMs === to ? "]" : ""}`;
		at += stepMs;
		return encoder.encode(chunk);
	};
};

async function receive(
	open: Transport,
	window: Pick<Request, "from" | "to">,
	interrupted: AbortSignal,
	deadline: number,
) {
	const attempt = new AbortController();
	const signal = AbortSignal.any([interrupted, attempt.signal]);
	// A blocking pull can starve the timeout timer. Check elapsed time before accepting any bytes.
	const check = () => {
		signal.throwIfAborted();
		if (performance.now() >= deadline) throw new Error("Aggregate deadline exceeded");
	};
	try {
		check();
		const buffer = new Uint8Array(limits.bytes);
		let used = 0;
		const accept = (chunk: Uint8Array) => {
			check();
			if (!chunk.byteLength || chunk.byteLength > buffer.length - used) throw new Error("Invalid aggregate chunk");
			buffer.set(chunk, used);
			used += chunk.byteLength;
		};
		if (typeof open === "function") {
			const pull = open({ ...scope, ...window }, signal);
			// No empty chunks: even one-byte fragmentation costs at most bytes + 1 pulls.
			for (;;) {
				check();
				const chunk = await pull();
				if (chunk === null) break;
				accept(chunk);
			}
		} else {
			await open.stream(window, signal, accept);
		}
		check();
		return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, used));
	} finally {
		attempt.abort();
	}
}

const read = Effect.fnUntraced(function* (window: Interval, deadline: number) {
	const { from, to } = yield* decodeWindow(window);
	if (to - from !== limits.buckets * limits.stepMs) return yield* refusal("Invalid aggregate window.");
	const open = yield* Source;
	const text = yield* Effect.tryPromise({
		try: (signal) => receive(open, { from, to }, signal, deadline),
		catch: () => refusal("Aggregate unavailable."),
	});
	return [...(yield* decodeCounts(yield* decimalJson(text)))];
});

/** Only trusted server code supplies a transport. Never forward a reply or transport error on failure. */
export async function readAggregate(
	window: Interval,
	signal: AbortSignal,
	transport: Transport = local,
): Promise<number[]> {
	const deadline = performance.now() + limits.timeoutMs;
	if (signal.aborted) throw new DOMException("Read aborted", "AbortError");
	try {
		const result = await runRoam(
			read(window, deadline).pipe(
				Effect.provideService(Source, transport),
				Effect.timeout(limits.timeoutMs),
				Effect.mapError(() => refusal("Aggregate unavailable.")),
			),
			withAbortSignal(signal, BACKGROUND_CONTEXT),
		);
		if (signal.aborted || performance.now() >= deadline) throw refusal("Aggregate unavailable.").cause;
		return result;
	} catch (error) {
		if (signal.aborted) throw new DOMException("Read aborted", "AbortError");
		throw error;
	}
}
