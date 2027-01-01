import { signalIds } from "../checkout.ts";
import { epochOf } from "@earendil-works/pi-roam/v1";
import type { Definition } from "../model.ts";

export const epoch = Date.UTC(2026, 0, 1);
export function fixture(panels: number, duration: number, stepMs: number, to = epoch): Definition {
	return {
		scope: { window: { from: epochOf(to - duration), to: epochOf(to) }, stepMs, service: "api", region: "a" },
		binding: { source: "synthetic", template: "signals.v1" },
		links: [],
		panels: Array.from({ length: panels }, (_, i) => ({
			id: `p${i}`,
			kind: "plot",
			title: `Plot ${i}`,
			input: "series",
		})),
	};
}

export function denseBoard(to = epoch): Definition {
	const definition = fixture(16, 6 * 60 * 60_000, 30_000, to);
	const binding = { source: "synthetic", template: "signals.v1", streams: 64 } as const;
	definition.binding = binding;
	const ids = signalIds(64);
	definition.panels.forEach((p, i) => {
		if (p.kind === "plot") p.series = ids.slice(i * 4, i * 4 + 4);
	});
	return definition;
}
