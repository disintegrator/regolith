import { epochOf } from "@earendil-works/pi-roam/v1";
import { CHECKOUT_LENGTH, CHECKOUT_STEP } from "./checkout.ts";
import type { Definition, Panel } from "./model.ts";

export type Layout = Pick<Definition, "panels" | "links">;
type Change = "up" | "down" | "remove" | "duplicate" | ((panel: Panel) => Panel);

/** Order is presentation, never identity. Removal also removes incident links. A copy starts unlinked. */
export function changePanel(layout: Layout, id: string, change: Change): Layout {
	const { panels, links } = layout;
	const index = panels.findIndex((p) => p.id === id);
	const panel = panels[index];
	if (!panel) return layout;
	if (typeof change === "function") return { panels: panels.with(index, change(panel)), links };
	if (change === "remove")
		return panels.length === 1
			? layout
			: { panels: panels.toSpliced(index, 1), links: links.filter((link) => link.from !== id && link.to !== id) };
	if (change === "duplicate") {
		if (panels.length >= 60) return layout;
		let n = 1;
		const ids = new Set(panels.map((p) => p.id));
		while (ids.has(`panel-${n}`)) n++;
		return { panels: panels.toSpliced(index + 1, 0, { ...panel, id: `panel-${n}` }), links };
	}
	const target = index + (change === "up" ? -1 : 1);
	const other = panels[target];
	return other ? { panels: panels.with(index, other).with(target, panel), links } : layout;
}

type Binding = NonNullable<Definition["binding"]>;

/** Keep the series count in the draft when switching sources, but write it only to the flexible template. */
export function bindingFor(template: Binding["template"], streams?: number): Binding {
	return template === "signals.v1" && streams !== undefined
		? { source: "synthetic", template, streams }
		: { source: "synthetic", template };
}

export function sourceLabel(binding: Binding) {
	return binding.template === "signals.v1" && binding.streams !== undefined
		? `${binding.template} × ${binding.streams}`
		: binding.template;
}

export function fields({ scope, binding, panels, links }: Definition) {
	return {
		service: scope.service,
		region: scope.region,
		from: new Date(scope.window.from).toISOString(),
		to: new Date(scope.window.to).toISOString(),
		step: String(scope.stepMs),
		template: binding?.template,
		streams: binding?.streams,
		panels,
		links,
	};
}
export type Draft = ReturnType<typeof fields>;

// Parse as UTC only. Reject calendar overflow rather than silently shifting an invalid date into the next month.
function utc(text: string) {
	if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(text)) return;
	const ms = Date.parse(text);
	const expected = text.includes(".") ? text : `${text.slice(0, -1)}.000Z`;
	if (Number.isFinite(ms) && new Date(ms).toISOString() === expected) return ms;
}

export function definitionOf({
	service,
	region,
	from,
	to,
	step,
	template,
	streams,
	panels,
	links,
}: Draft): Definition | undefined {
	const start = utc(from);
	if (start === undefined) return;
	const fixed = template === "checkout.v1";
	const end = fixed ? start + CHECKOUT_LENGTH : utc(to);
	if (end === undefined || (!fixed && !/^\d+$/.test(step))) return;
	return {
		scope: {
			service,
			region,
			window: { from: epochOf(start), to: epochOf(end) },
			stepMs: fixed ? CHECKOUT_STEP : Number(step),
		},
		...(template ? { binding: bindingFor(template, streams) } : {}),
		panels,
		links,
	};
}

/** Include order, additions, removals and changes made by a concurrent editor, even to fields not editable here. */
export function differences(current: Definition, draft: Definition) {
	const before = parts(current);
	const after = parts(draft);
	return [...new Set([...before.keys(), ...after.keys()])]
		.filter((key) => JSON.stringify(before.get(key)) !== JSON.stringify(after.get(key)))
		.map((key) => ({ key, current: before.get(key), draft: after.get(key) }));
}
function parts({ scope, binding, panels, links }: Definition) {
	const parts = new Map<string, string | { panel: Panel; index: number }>();
	parts.set(
		"scope",
		`${scope.service} · ${scope.region} · ${new Date(scope.window.from).toISOString()} → ${new Date(scope.window.to).toISOString()} · ${scope.stepMs} ms`,
	);
	if (binding) parts.set("binding", sourceLabel(binding));
	panels.forEach((panel, index) => parts.set(`panel/${panel.id}`, { panel, index }));
	parts.set("links", links.map((link) => `${link.from} → ${link.to} (${link.by})`).join(", "));
	return parts;
}
