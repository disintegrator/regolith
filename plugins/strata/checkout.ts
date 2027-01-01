// A deterministic, read-only source. It has no access to MCP, a clock or the network.
import { epochOf, epochPlus } from "@earendil-works/pi-roam/v1";
import type { Definition, Frames, Publication, Series } from "./model.ts";

export const CHECKOUT_STEP = 10_000;
export const CHECKOUT_LENGTH = 24 * CHECKOUT_STEP;
const HOUR = 3_600_000;
const start = epochOf(Date.UTC(2026, 11, 8, 14, 3));

/** The synthetic binding can name its records during preflight, without running a read. */
export const checkoutTargets = {
	latency: ["current", "previous"],
	spans: ["checkout", "payment"],
	logs: ["deploy", "retry-1", "retry-2"],
};

export function demo(): Publication {
	return {
		definition: {
			scope: {
				window: { from: start, to: epochPlus(start, CHECKOUT_LENGTH) },
				stepMs: CHECKOUT_STEP,
				service: "checkout",
				region: "eu-west",
			},
			binding: { source: "synthetic", template: "checkout.v1" },
			panels: [
				{ id: "trend", title: "Checkout p99", kind: "plot", input: "latency", thresholdMs: 2_000 },
				{ id: "trace", title: "Slow checkout", kind: "waterfall", input: "spans" },
				{ id: "logs", title: "Payment events", kind: "rows", input: "logs" },
			],
			links: [
				{ from: "trend", to: "trace", by: "interval" },
				{ from: "trend", to: "logs", by: "interval" },
				{ from: "trace", to: "logs", by: "trace" },
			],
		},
		marks: [
			{
				focus: {
					selection: {
						series: "current",
						interval: { from: epochPlus(start, 80_000), to: epochPlus(start, 140_000) },
					},
				},
				note: "Checkout p99 rose from 480 ms to 3.1 s. The previous hour stayed below 500 ms.",
			},
			{
				focus: { selection: { span: "payment", rows: ["retry-1", "retry-2"] }, expanded: ["checkout"] },
				note: "Payment occupied 2.8 s of one slow checkout. Two retries share its trace.",
			},
		],
	};
}

/** A second read of the same absolute window sees a late arrival, not a different timestamp on an old row. */
export function checkout({ scope: { window, service } }: Definition, late: boolean): Frames {
	const { from } = window;
	const traceId = "trace-91";
	const line = (id: string, label: string, offsetMs: number, values: number[]): Series => ({
		id,
		label,
		offsetMs,
		stepMs: CHECKOUT_STEP,
		unit: "ms",
		aggregation: "p99",
		samples: values.map((value, i) => ({ at: epochPlus(from, i * CHECKOUT_STEP - offsetMs), value })),
	});
	const frames: Frames = {
		version: late ? "checkout-v2" : "checkout-v1",
		coverage: { ...window },
		truncated: false,
		latency: [
			line(
				"current",
				"Current",
				0,
				[
					480, 470, 492, 506, 481, 463, 473, 486, 690, 832, 1390, 2240, 3100, 1790, 816, 642, 524, 502, 498, 460,
					472, 488, 470, 483,
				],
			),
			line(
				"previous",
				"Previous hour",
				HOUR,
				[
					436, 408, 395, 420, 430, 452, 439, 409, 396, 410, 422, 438, 457, 432, 394, 381, 408, 413, 425, 450, 467,
					458, 425, 440,
				],
			),
		],
		spans: [
			{
				id: "checkout",
				traceId,
				name: "POST /checkout",
				start: epochPlus(from, 122_100),
				durationMs: 3_100,
				status: "ok",
			},
			{
				id: "payment",
				traceId,
				parent: "checkout",
				name: "payment",
				start: epochPlus(from, 122_300),
				durationMs: 2_800,
				status: "ok",
			},
		],
		logs: [
			{ id: "deploy", at: epochPlus(from, 60_000), severity: "info", service, message: "Checkout deploy" },
			{
				id: "retry-1",
				at: epochPlus(from, 123_150),
				severity: "warn",
				service,
				traceId,
				message: "Payment retry 1 · waiting 900 ms",
			},
			{
				id: "retry-2",
				at: epochPlus(from, 124_150),
				severity: "warn",
				service,
				traceId,
				message: "Payment retry 2 · waiting 900 ms",
			},
		],
		events: [{ id: "deploy", at: epochPlus(from, 60_000), label: "Deploy" }],
	};
	if (late)
		frames.logs.splice(2, 0, {
			id: "late",
			at: epochPlus(from, 124_060),
			severity: "error",
			service,
			traceId,
			message: "Payment gateway timeout (late arrival)",
		});
	return frames;
}
