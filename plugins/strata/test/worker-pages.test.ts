import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf } from "@earendil-works/pi-roam/v1";
import { checkout, demo } from "../checkout.ts";
import type { Anchor, Capture, Thread } from "../model.ts";
import { inspectPage, threadPage } from "../worker-pages.ts";

const { definition } = demo();
const frames = checkout(definition, false);
const capture: Capture = { id: "first", createdAt: epochOf(0), revision: 1, definition, frames };
const authored = { author: { kind: "example" }, at: epochOf(1) } as const;

it("an interval cuts the aligned comparison but preserves source times, nulls and the exclusive end", () => {
	const from = frames.series[0].samples[12].at;
	const interval = { from: epochOf(from + 1), to: epochOf(from + 20_000) };
	const mark: Anchor = { ...authored, id: "a", focus: { selection: { series: "previous", interval } } };
	const data = structuredClone(capture);
	const previous = data.frames.series[1];
	previous.samples[13].value = null;
	const page = inspectPage(data, { anchors: [mark], threads: [] }, 0, mark);
	assert.equal(page.kind, "capture");
	assert.deepEqual(
		page.rows.filter((r) => r.kind === "series").map((r) => r.series),
		[{ ...previous, samples: previous.samples.slice(12, 14) }],
	);
});

it("escaped text hits the byte limit before the row limit, without skipping or splitting messages", () => {
	const data = structuredClone(capture);
	const message = "a" + "\u0001".repeat(1999);
	for (const log of data.frames.logs) log.message = message;
	const review = { anchors: [], threads: [] };
	const page = inspectPage(data, review, 0);
	assert.equal(page.kind, "capture");
	assert.ok(page.next);
	assert.deepEqual(
		page.rows.filter((r) => r.kind === "log").map((r) => r.log),
		data.frames.logs.slice(0, 1),
	);
	const next = inspectPage(data, review, page.next);
	assert.equal(next.kind, "capture");
	assert.deepEqual(next.rows[0], { kind: "log", log: data.frames.logs[1] });
	const discussion: Thread = {
		id: "q",
		anchor: "a",
		resolved: false,
		comments: ["one", "two"].map((id) => ({ ...authored, id, text: message, citations: [] })),
	};
	const first = threadPage(discussion, 0);
	assert.equal(first.next, 1);
	assert.deepEqual(threadPage(discussion, first.next).rows, [discussion.comments[1]]);
});
