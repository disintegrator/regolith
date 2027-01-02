import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useId } from "react";
import styles from "./board.module.css";
import { period } from "./inspection.ts";
import layout from "./layout.module.css";
import { liveMessages } from "./live-messages.ts";
import type { Definition, Group, Panel } from "./model.ts";

type Layout = Pick<Definition, "panels" | "groups"> & {
	scope: Pick<Definition["scope"], "window" | "stepMs"> & { service?: string; region?: string };
};

type Item = Panel | { group: Group; items: Item[] };

/** Create each branch on its first visible panel. This orders siblings without sorting, and omits empty groups. */
function panelTree({ panels, groups }: Layout, alone?: string): Item[] {
	const visible = alone ? panels.filter((panel) => panel.id === alone) : panels;
	if (!groups) return visible;
	const root: Item[] = [];
	const byId = new Map(groups.map((group) => [group.id, group]));
	const placed = new Map<string, Item[]>();
	function children(id?: string): Item[] {
		if (!id) return root;
		const found = placed.get(id);
		if (found) return found;
		const group = byId.get(id);
		if (!group) return root;
		const items: Item[] = [];
		placed.set(id, items);
		children(group.parent).push({ group, items });
		return items;
	}
	for (const panel of visible) children(panel.group).push(panel);
	return root;
}

/** Keep the focused panel under its original keys, but remove group labels and layout while it fills the pane. */
export function PanelGroups({
	definition,
	alone,
	children,
}: {
	definition: Layout;
	alone?: string;
	children: (panel: Panel) => ReactNode;
}) {
	const { t } = useMessages(liveMessages);
	const prefix = useId();
	const { service, region, window, stepMs } = definition.scope;
	const scope = [service, region, period(window), t("step", stepMs / 1000)].filter(Boolean).join(" · ");
	function render(item: Item): ReactNode {
		if (!("items" in item)) return children(item);
		const { group, items } = item;
		const title = `${prefix}-${group.id}-title`;
		const description = `${prefix}-${group.id}-scope`;
		return (
			<div
				key={`group/${group.id}`}
				className={layout.group}
				data-width="full"
				data-strata-group={alone ? undefined : group.id}
				role={alone ? undefined : "group"}
				aria-labelledby={alone ? undefined : title}
				aria-describedby={alone ? undefined : description}
			>
				{!alone && (
					<div className={layout.groupHeader}>
						<strong id={title}>{group.title}</strong>
						<span id={description} className={styles.meta}>
							{scope}
						</span>
					</div>
				)}
				<div className={layout.panels} data-layout={alone ? "column" : group.layout}>
					{items.map(render)}
				</div>
			</div>
		);
	}
	return <div className={layout.panels}>{panelTree(definition, alone).map(render)}</div>;
}
