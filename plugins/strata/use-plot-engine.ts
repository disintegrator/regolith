import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { type Engine, jsEngine, loadEngine } from "./engine.ts";
import type { Frames } from "./model.ts";
import { summaryThreshold } from "./plot.ts";

/** One instance per mounted investigation. Each immutable snapshot gets a fresh
 * view, shared across panels and retained through cursor moves and zooms. */
export function usePlotEngine(frames: Frames): Engine {
	const [base, setBase] = useState<Engine>(jsEngine);
	const { enabled, engine } = useMemo(() => {
		const records = Math.max(frames.logs.length, frames.spans.length);
		const resident =
			records >= summaryThreshold ||
			(frames.blocks ?? frames.series).some(
				(stream) => ("samples" in stream ? stream.samples.length : stream.values.length) >= summaryThreshold,
			);
		if (resident) return { enabled: true, engine: base.resident?.() ?? base };
		// Small linked captures still use the board's interval engine, without a resident arena.
		return { enabled: records > 0, engine: records > 0 ? base : jsEngine };
	}, [base, frames]);
	useEffect(() => {
		if (!enabled || base !== jsEngine) return;
		const controller = new AbortController();
		void loadEngine(controller.signal).then((next) => {
			if (!controller.signal.aborted) setBase(next);
		});
		return () => controller.abort();
	}, [enabled, base]);
	// A replacement may already own the arena. Only reset the outgoing view;
	// unlike permanent disposal this also permits React to reconnect its effects.
	useLayoutEffect(() => () => engine.reset?.(), [engine]);
	return engine;
}
