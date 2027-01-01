import { epochPlus } from "@earendil-works/pi-roam/v1";
import type { Block, Frames, Series } from "./model.ts";

export function unpack({ start, values, ...line }: Block): Series {
	return { ...line, samples: values.map((value, i) => ({ value, at: epochPlus(start, i * line.stepMs) })) };
}

/** A column encodes regular source time once. Do not infer a step from a missing record or fill in a null.
 * The caller validates the count, start, resolution and last timestamp before the UI expands a full frame. */
export function* linesOf({ series, blocks }: Frames, id?: string): Generator<Series> {
	if (!blocks) {
		for (const line of series) if (!id || id === line.id) yield line;
		return;
	}
	for (const block of blocks) if (!id || id === block.id) yield unpack(block);
}

export function seriesOf(frames: Frames): Series[] {
	return frames.blocks ? Array.from(linesOf(frames)) : frames.series;
}
