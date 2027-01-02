import { type Engine, jsEngine } from "./engine-core.ts";
import { type Line, summaryThreshold } from "./plot.ts";

export type SeriesMode = "all" | "peak" | "mean";

function matchingLines(lines: Line[], filter: string): Line[] {
	const query = filter.trim().toLowerCase();
	return query ? lines.filter(({ series }) => series.label.toLowerCase().includes(query)) : lines;
}

/** The visible slice includes a partial bucket at the left edge. Rank those
 * original buckets, never the downsampled SVG or the latest non-gap sample. */
export function seriesView(lines: Line[], filter: string, mode: SeriesMode, engine: Engine) {
	const matches = matchingLines(lines, filter);
	if (mode === "all" || !matches.length) return { visible: matches, matched: matches.length, unsafe: 0 };
	let unsafe = 0;
	let large = false;
	const scores = new Float64Array(matches.length);
	for (const [i, line] of matches.entries()) {
		const { values, start, end } = line;
		const resident = values.length >= summaryThreshold;
		large ||= resident;
		if (mode === "peak") scores[i] = line.max ?? NaN;
		else {
			const summary =
				resident && engine.aggregate
					? engine.aggregate(values, start, end)
					: jsEngine.aggregate(values, start, end);
			if (summary.mean === undefined && summary.count > 0) unsafe++;
			scores[i] = summary.mean ?? NaN;
		}
	}
	const order = large && engine.topK ? engine.topK(scores, 5) : jsEngine.topK(scores, 5);
	return { visible: Array.from(order, (index) => matches[index]), matched: matches.length, unsafe };
}

export function rankedLines(lines: Line[], filter: string, mode: SeriesMode, engine: Engine): Line[] {
	return seriesView(lines, filter, mode, engine).visible;
}
