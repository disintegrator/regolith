import { bindingFor } from "./authoring.ts";
import { demo, signalIds } from "./checkout.ts";
import type { Definition, Group, Panel, Transform } from "./model.ts";

/** A positive list, not a clone. Even IDs, timestamps or variable values could identify an incident. */
export function templateOf(
	definition: Definition,
	defaultTitle: (panel: Pick<Panel, "kind">, index: number) => string,
	includeCaptions = false,
): Definition | undefined {
	if (!definition.binding) return;
	const binding = bindingFor(definition.binding.template, definition.binding.streams);
	const ids = new Map(definition.panels.map(({ id }, i) => [id, `panel-${i + 1}`]));
	if (
		ids.size !== definition.panels.length ||
		definition.links.some((link) => !ids.has(link.from) || !ids.has(link.to))
	)
		return;
	const groupIds = new Map<string, string>();
	const groups: Group[] = [];
	for (const group of definition.groups ?? []) {
		const id = `group-${groups.length + 1}`;
		const parent = group.parent && groupIds.get(group.parent);
		if (groupIds.has(group.id) || (group.parent && !parent)) return;
		groupIds.set(group.id, id);
		groups.push({
			id,
			layout: group.layout,
			title: includeCaptions ? group.title : id,
			...(parent ? { parent } : {}),
		});
	}
	// Only fixed synthetic signals keep their IDs. Resolve derived inputs in dependency order; never copy an
	// unknown reference as a fallback, even when the user elected to keep the labels.
	const series = new Map(signalIds(binding.streams ?? 2).map((id) => [id, id]));
	const transforms: Transform[] = [];
	for (const transform of definition.transforms ?? []) {
		const id = `transform-${transforms.length + 1}`;
		const left = series.get(transform.left);
		const right = series.get(transform.right);
		if (!left || !right || series.has(transform.id)) return;
		series.set(transform.id, id);
		transforms.push({
			id,
			label: includeCaptions ? transform.label : id,
			operation: transform.operation,
			left,
			right,
		});
	}
	const panels: Panel[] = [];
	for (const panel of definition.panels) {
		const group = panel.group && groupIds.get(panel.group);
		if (panel.group && !group) return;
		const layout = {
			id: ids.get(panel.id)!,
			title: includeCaptions ? panel.title : defaultTitle({ kind: panel.kind }, panels.length),
			width: panel.width ?? "full",
			collapsed: !!panel.collapsed,
			...(group ? { group } : {}),
		};
		switch (panel.kind) {
			case "plot":
				if (panel.series?.some((input) => !series.has(input))) return;
				panels.push({
					...layout,
					kind: "plot",
					input: "series",
					...(panel.display && { display: panel.display }),
					...(panel.series && { series: panel.series.map((input) => series.get(input)!) }),
					...(panel.threshold && { threshold: { unit: panel.threshold.unit, value: panel.threshold.value } }),
				});
				break;
			case "rows":
				panels.push({ ...layout, kind: "rows", input: "logs" });
				break;
			case "waterfall":
				panels.push({ ...layout, kind: "waterfall", input: "spans" });
				break;
		}
	}
	return {
		binding,
		scope: demo().definition.scope,
		...(groups.length ? { groups } : {}),
		...(transforms.length ? { transforms } : {}),
		panels,
		links: definition.links.map(({ from, to, by }) => ({ from: ids.get(from)!, to: ids.get(to)!, by })),
	};
}
