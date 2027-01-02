// Browser-only projection. Views consume the bounded rows of one completed cycle, never queries or bindings.
import { epochOf } from "@earendil-works/pi-roam/v1";
import type { DashboardResult } from "../contract.ts";
import type { Series } from "../model.ts";
import { dashboardSlots } from "./dashboard-args.ts";
import {
	dashboardLimits as limits,
	type DashboardPanel,
	type DashboardPresentation,
	type DashboardRecipe,
	type DashboardView,
	validViews,
} from "./dashboard-recipe.ts";

type Layout = DashboardRecipe & DashboardPresentation;
type Chart = Pick<DashboardPanel, "id" | "title" | "description" | "display" | "group" | "unit" | "source">;

/** Use the same chart titles, grouping and vertical units before and after a reading. */
export function dashboardCharts({ panels, views }: Layout): Chart[] {
	if (!views)
		return panels.map(({ id, title, group, description, unit, display, source }) => ({
			id,
			title,
			group,
			description,
			unit,
			display,
			source,
		}));
	const aliases = new Map(panels.map((panel) => [panel.id, panel.source]));
	return views.map(({ inputs, id, title, group, description, unit, display }) => ({
		id,
		title,
		group,
		description,
		unit,
		display,
		source: [...new Set(inputs.map((input) => aliases.get(input)))].join(" · "),
	}));
}

type Input = { title: string; lines: Map<string, Series>; ungrouped: boolean };

// One surviving group does not make a grouped query a scalar. Match the adapter's
// grouping rules even if the other labels disappeared during this particular read.
function ungrouped(query: DashboardPanel["query"]) {
	return query.kind === "json"
		? query.label === undefined && query.series === undefined
		: !/\bby\s*\{/i.test(query.query);
}
const finite = (n: number) => Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER;

function indexInputs(recipe: Layout, result: DashboardResult, times: DashboardResult["window"]["from"][]) {
	if (result.panels.length !== recipe.panels.length) return null;
	const inputs = new Map<string, Input>();
	let count = 0;
	for (const [i, { id, series }] of result.panels.entries()) {
		const spec = recipe.panels[i]!;
		count += series.length;
		if (
			id !== spec.id ||
			inputs.has(id) ||
			series.length > limits.panelSeries ||
			count > limits.series ||
			count * times.length > limits.samples
		)
			return null;
		const lines = new Map<string, Series>();
		for (const line of series) {
			if (
				line.unit !== spec.unit ||
				lines.has(line.label) ||
				line.stepMs !== limits.stepMs ||
				line.offsetMs !== 0 ||
				line.samples.length > times.length
			)
				return null;
			// The grid doubles as the duplicate check. A sample with a null value still occupies its slot.
			const samples: Series["samples"] = [];
			for (const sample of line.samples) {
				const slot = (sample.at - result.window.from) / limits.stepMs;
				if (
					!Number.isInteger(slot) ||
					slot < 0 ||
					slot >= times.length ||
					times[slot] !== sample.at ||
					samples[slot] !== undefined ||
					(sample.value !== null && !finite(sample.value))
				)
					return null;
				samples[slot] = sample;
			}
			// Full, distinct, in-range samples cover every minute, even if they arrived out of order.
			if (line.samples.length < times.length)
				for (let i = 0; i < times.length; i++) samples[i] ??= { at: times[i]!, value: null };
			lines.set(line.label, { ...line, samples });
		}
		inputs.set(id, { title: spec.title, lines, ungrouped: ungrouped(spec.query) });
	}
	return inputs;
}

// Leave short names alone. Long titles, identical titles and literal suffixes cannot collapse legend entries.
function overlayLabel(text: string, used: Set<string>) {
	let label = text;
	for (let index = 1; label.length > 120 || used.has(label); index++) {
		const suffix = index === 1 ? "" : ` (${index})`;
		const length = 120 - suffix.length;
		label =
			(text.length <= length
				? text
				: `${text.slice(0, 48).replace(/\p{Cs}$/u, "")}…${text.slice(49 - length).replace(/^\p{Cs}/u, "")}`) +
			suffix;
	}
	used.add(label);
	return label;
}

function overlay(view: DashboardView, inputs: Input[]) {
	const series: Series[] = [];
	const used = new Set<string>();
	for (const { title, lines } of inputs)
		for (const line of lines.values()) {
			const label = inputs.length === 1 ? line.label : overlayLabel(`${title} · ${line.label}`, used);
			series.push({ ...line, id: `${view.id}.${series.length}`, label });
		}
	return series;
}

function arithmetic(view: DashboardView, lines: (Series | undefined)[], i: number) {
	const first = lines[0]?.samples[i]?.value;
	if (first == null) return null;
	let value = first;
	for (let j = 1; j < lines.length; j++) {
		const next = lines[j]?.samples[i]?.value;
		if (next == null) return null;
		switch (view.operation) {
			case "sum":
				value += next;
				break;
			case "difference":
				value -= next;
				break;
			case "ratio":
			case "percent":
				if (next === 0) return null;
				value = (value / next) * (view.operation === "percent" ? 100 : 1);
				break;
		}
		if (!finite(value)) return null;
	}
	return value;
}

/** Null rejects the entire presentation (including any over-budget fan-out), not just the last chart. */
export function dashboardViews(recipe: Layout, result: DashboardResult): DashboardResult | null {
	if (recipe.views === undefined) return result;
	if (!validViews(recipe)) return null;
	const { from } = result.window;
	// A one-shot historical read may use a different duration from the saved recipe.
	let slots: number;
	try {
		slots = dashboardSlots(result.window);
	} catch {
		return null;
	}
	const times = Array.from({ length: slots }, (_, i) => epochOf(from + i * limits.stepMs));
	const indexed = indexInputs(recipe, result, times);
	if (!indexed) return null;
	const panels: DashboardResult["panels"] = [];
	let count = 0;
	for (const view of recipe.views) {
		const inputs = view.inputs.map((id) => indexed.get(id)!);
		const multiple = inputs.some((input) => input.lines.size > 1);
		const combine = view.operation !== "overlay";
		if (combine && view.align === "singleton" && multiple) return null;
		const singleton =
			combine &&
			!multiple &&
			(view.align === "singleton" || (view.align === undefined && inputs.every((input) => input.ungrouped)));
		const names = new Set(inputs.flatMap((input) => [...input.lines.keys()]));
		const labels = singleton && names.size > 1 ? [view.title] : [...names];
		const size = combine ? labels.length : inputs.reduce((n, input) => n + input.lines.size, 0);
		count += size;
		if (
			size > limits.panelSeries ||
			size * times.length > limits.panelSamples ||
			count > limits.series ||
			count * times.length > limits.samples
		)
			return null;
		const series =
			view.operation === "overlay"
				? overlay(view, inputs)
				: labels.map((label, index): Series => {
						const lines = inputs.map(({ lines }) => (singleton ? lines.values().next().value : lines.get(label)));
						return {
							id: `${view.id}.${index}`,
							label,
							unit: view.unit,
							aggregation:
								view.operation === "sum" || view.operation === "difference" ? view.operation : "ratio",
							stepMs: limits.stepMs,
							offsetMs: 0,
							samples: times.map((at, i) => ({ at, value: arithmetic(view, lines, i) })),
						};
					});
		panels.push({ id: view.id, series });
	}
	return { ...result, panels };
}
