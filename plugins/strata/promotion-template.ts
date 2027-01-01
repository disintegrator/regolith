import { bindingFor } from "./authoring.ts";
import { demo } from "./checkout.ts";
import type { Definition, Panel } from "./model.ts";

/** A positive list, not a clone. Even the source panel IDs, time and variable values could identify an incident. */
export function templateOf(
	definition: Definition,
	caption: (panel: Panel, index: number) => string,
): Definition | undefined {
	if (!definition.binding) return;
	const ids = new Map(definition.panels.map(({ id }, i) => [id, `panel-${i + 1}`]));
	const panels = definition.panels.map((panel, i): Panel => {
		const layout = {
			id: ids.get(panel.id)!,
			title: caption(panel, i),
			width: panel.width ?? "full",
			collapsed: !!panel.collapsed,
		};
		switch (panel.kind) {
			case "plot":
				return {
					...layout,
					kind: "plot",
					input: "series",
					...(panel.display && { display: panel.display }),
					...(panel.series && { series: panel.series }),
					...(panel.threshold && { threshold: { unit: panel.threshold.unit, value: panel.threshold.value } }),
				};
			case "rows":
				return { ...layout, kind: "rows", input: "logs" };
			case "waterfall":
				return { ...layout, kind: "waterfall", input: "spans" };
		}
	});
	return {
		binding: bindingFor(definition.binding.template, definition.binding.streams),
		scope: demo().definition.scope,
		panels,
		links: definition.links.map(({ from, to, by }) => ({ from: ids.get(from)!, to: ids.get(to)!, by })),
	};
}
