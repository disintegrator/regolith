// Metadata only. A proposal may name an exact destination, never supply its ID, arguments or a grant.
import type { DashboardTool } from "./contract.ts";
import type { NamedSource } from "./dashboard-review.tsx";
import { type DashboardPresentation, type DashboardRecipe, validPresentation } from "./source/dashboard-recipe.ts";
import { datadogTool } from "./source/datadog-template.ts";

type Source = { id: string; name: string };

/** Resolve the entire proposal or none. Never use a hint as a lookup key against a remote API. */
export async function hintedSources(
	recipe: DashboardRecipe,
	presentation: DashboardPresentation,
	rows: Source[],
	list: (id: string) => Promise<DashboardTool[]>,
): Promise<NamedSource[] | null> {
	if (
		!validPresentation(recipe, presentation) ||
		!presentation.sourceHints?.length ||
		new Set(rows.map((row) => row.id)).size !== rows.length
	)
		return null;
	const aliases = new Set(recipe.panels.map((panel) => panel.source));
	const choices: NamedSource[] = [];
	const cache = new Map<string, DashboardTool[]>();
	for (const alias of aliases) {
		const hint = presentation.sourceHints.find((item) => item.alias === alias);
		// Unhinted Datadog aliases retain the unique tool rule. Generic operations always need an explicit hint.
		if (!hint && recipe.panels.some((panel) => panel.source === alias && panel.query.kind !== "datadog")) return null;
		const candidates = hint ? rows.filter((row) => row.name === hint.server) : rows;
		if (hint && candidates.length !== 1) return null;
		let found: NamedSource | undefined;
		for (const { id, name } of candidates) {
			const tools = cache.get(id) ?? (await list(id));
			cache.set(id, tools);
			if (!tools.length) return null;
			const matches = tools.filter((item) => item.name === (hint?.tool ?? datadogTool));
			if (!matches.length) continue;
			if (found || matches.length !== 1) return null;
			const [{ name: tool, fingerprint }] = matches;
			found = { alias, source: id, name, tool, fingerprint };
		}
		if (!found) return null;
		choices.push(found);
	}
	return choices;
}
