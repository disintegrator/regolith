// Offline. Import into the editor, never into a source binding. No lookup, interpolation or execution here.
import * as Predicate from "effect/Predicate";
import { formulaReference } from "./dashboard-formula.ts";
import {
	dashboardLimits,
	type DashboardPanel,
	type DashboardRecipe,
	type DashboardPresentation,
	validPresentation,
	validRecipe,
} from "./dashboard-recipe.ts";

export const dashboardImportLimit = 524288;
type Language = "en" | "de";
const messages = {
	invalid: [
		"Check the dashboard JSON, size, filter values, views and source hints. Remove credentials and source bindings.",
		"Dashboard-JSON, Größe, Filterwerte, Ansichten und Quellenhinweise prüfen. Zugangsdaten und Quellenbindungen entfernen.",
	],
	unsupported: [
		"No supported timeseries. Check the metric queries and template variables.",
		"Keine unterstützten Zeitreihen. Metrikabfragen und Vorlagenvariablen prüfen.",
	],
	overlay: [
		"Additional queries, formulas, markers or event overlays were omitted. Review each panel.",
		"Zusätzliche Abfragen, Formeln, Markierungen oder Ereignisse wurden ausgelassen. Jedes Panel prüfen.",
	],
	skipped: [
		"Unsupported widgets or expressions were skipped.",
		"Nicht unterstützte Widgets oder Ausdrücke wurden übersprungen.",
	],
	filters: [
		"Choose one literal value for each empty filter before running or exporting.",
		"Vor Ausführung oder Export für jeden leeren Filter einen Einzelwert wählen.",
	],
	defaults: [
		"Review the imported queries, panel units and time range. Refresh is off.",
		"Importierte Abfragen, Panel-Einheiten und Zeitraum prüfen. Aktualisierung ist aus.",
	],
};
type Message = keyof typeof messages;
const message = (key: Message, language: Language) => messages[key][language === "de" ? 1 : 0];

// Inspect even fields we discard. Bound the tree before walking widget groups; never quote the input in errors.
const forbidden =
	/^(?:proto|constructor|prototype|bindings?|fingerprint|credentials?|auth(?:orization)?|cookies?|headers?|password|passwd|(?:api|app|private|access)key|(?:api|access|refresh|auth|bearer|session)?token|(?:client)?secret)$/i;
function inspect(value: unknown) {
	let nodes = 30000;
	let fields = 0;
	function visit(item: unknown, depth: number) {
		if (depth > 24 || --nodes < 0) throw new Error();
		if (typeof item === "string") {
			if (
				/\b(?:Bearer|Basic)\s+\S+|:\/\/[^/\s]+@|-----BEGIN [A-Z ]{0,32}PRIVATE KEY-----|\b(?:password|api[_-]?key|token|secret)\s*[:=]\s*\S+/i.test(
					item,
				)
			)
				throw new Error();
		} else if (Array.isArray(item)) {
			for (const child of item) visit(child, depth + 1);
		} else if (Predicate.isObject(item)) {
			for (const [name, child] of Object.entries(item)) {
				fields++;
				if (forbidden.test(name.replace(/[-_ ]/g, ""))) throw new Error();
				visit(child, depth + 1);
			}
		} else if (typeof item === "number" && !Number.isFinite(item)) throw new Error();
	}
	visit(value, 0);
	return fields;
}

function portable(value: unknown) {
	if (!validRecipe(value)) throw new Error();
	for (const { query } of value.panels) if (query.kind === "json") inspect(JSON.parse(query.args));
	return value;
}

/** Export the recipe itself. Do not silently strip unknown fields from a binding, snapshot or newer format. */
export function exportDashboard(
	recipe: DashboardRecipe,
	language: Language = "en",
	presentation?: DashboardPresentation,
): string {
	try {
		inspect(recipe);
		portable(recipe);
		if (presentation !== undefined) {
			inspect(presentation);
			if (!validPresentation(recipe, presentation)) throw new Error();
		}
		const text = JSON.stringify({ ...recipe, presentation }, null, 2);
		if (text.length <= dashboardImportLimit) return text;
	} catch {
		/* Never expose parser diagnostics. */
	}
	throw new Error(message("invalid", language));
}

function list(input: unknown): unknown[] {
	if (!Array.isArray(input)) throw new Error();
	return input;
}
function text(input: unknown) {
	if (typeof input !== "string" || !input.trim()) throw new Error();
	return input.trim();
}
function variable(input: unknown) {
	if (!Predicate.isObject(input)) throw new Error();
	const name = text(input.name);
	const prefix = text(input.prefix ?? name);
	if (!/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(name) || !/^[A-Za-z_][A-Za-z0-9_.-]{0,95}$/.test(prefix))
		throw new Error();
	const defaults = input.defaults === undefined ? [input.default] : list(input.defaults);
	const choice = defaults.length === 1 ? defaults[0] : undefined;
	const value = choice == null || choice === "*" || choice === "" ? "" : text(choice);
	return { name, prefix, value };
}

// A bare $name represents a tag predicate. $name.value needs an explicit tag key. Only rewrite whole
// variables inside the selector; do not infer a new scope for an unknown or partial reference.
function template(raw: string, tags: Map<string, string>) {
	if (raw.length > 2048 || raw.includes("${")) throw new Error();
	return raw.replace(
		/\$([A-Za-z_]\w*)(\.value)?/g,
		(match: string, name: string, suffix: string | undefined, at: number) => {
			const prefix = tags.get(name);
			const before = raw.slice(0, at);
			const after = raw.slice(at + match.length);
			const keyed = before.endsWith(":");
			if (
				!prefix ||
				!/\{[^{}]*$/.test(before) ||
				(!keyed && (suffix || !/[{, !]$/.test(before))) ||
				!/^[, }]/.test(after)
			)
				throw new Error();
			return (keyed ? "" : `${prefix}:`) + "${" + name + "}";
		},
	);
}

// A single named metric, optionally scaled by a simple arithmetic expression. Never evaluate a formula.
function metric(
	request: unknown,
	tags: Map<string, string>,
	warnings: Set<Message>,
): DashboardPanel["query"] | undefined {
	if (!Predicate.isObject(request)) return;
	if (request.q !== undefined && request.queries === undefined && request.formulas === undefined)
		return { kind: "datadog", query: template(text(request.q), tags) };
	const queries = list(request.queries ?? []);
	const formulas = list(request.formulas ?? []);
	if (queries.length > 1 || formulas.length > 1) warnings.add("overlay");
	const first = formulas[0];
	const formula = Predicate.isObject(first) ? text(first.formula) : undefined;
	if (formulas.length && !formula) return;
	const name = formula && formulaReference(formula);
	if (formula && !name) return;
	const candidates = name ? queries.filter((q) => Predicate.isObject(q) && q.name === name) : queries.slice(0, 1);
	const q = candidates[0];
	if (
		candidates.length !== 1 ||
		!Predicate.isObject(q) ||
		(q.data_source !== undefined && q.data_source !== "metrics")
	)
		return;
	const query = template(text(q.query), tags);
	if (!formula || formula === name) return { kind: "datadog", query };
	return {
		kind: "datadog",
		query,
		formula: formula.replace(/[A-Za-z_]\w*\b(?! *\()/g, (word) => (word === name ? "query0" : word)),
	};
}

function convert(input: Record<string, unknown>, warnings: Set<Message>) {
	const variables = list(input.template_variables ?? []).map(variable);
	const tags = new Map(variables.map((v) => [v.name, v.prefix]));
	const filters = variables.map(({ name, value }) => ({ name, label: name, value }));
	const panels: DashboardPanel[] = [];
	function widgets(items: unknown, group?: string) {
		for (const widget of list(items)) {
			if (!Predicate.isObject(widget) || !Predicate.isObject(widget.definition)) throw new Error();
			const def = widget.definition;
			if (def.type === "group") {
				widgets(def.widgets, [group, text(def.title)].filter(Boolean).join(" / "));
				continue;
			}
			if (def.type !== "timeseries") {
				warnings.add("skipped");
				continue;
			}
			const requests = list(def.requests);
			if (requests.length > 1 || list(def.markers ?? []).length || list(def.events ?? []).length)
				warnings.add("overlay");
			const query = metric(requests[0], tags, warnings);
			if (!query) {
				warnings.add("skipped");
				continue;
			}
			if (panels.length >= dashboardLimits.panels) throw new Error();
			const id = `panel-${panels.length + 1}`;
			panels.push({
				id,
				title: def.title ? text(def.title) : id,
				...(group ? { group } : {}),
				source: "main",
				display: "line",
				unit: "scalar",
				aggregation: "last",
				query,
			});
		}
	}
	widgets(input.widgets);
	if (!panels.length) return;
	const recipe: DashboardRecipe = { version: 1, title: text(input.title), minutes: 15, refresh: 0, filters, panels };
	// Missing or wildcard defaults are drafts, not runnable values. Validate everything else now.
	if (!validRecipe({ ...recipe, filters: filters.map((f) => ({ ...f, value: f.value || "x" })) })) throw new Error();
	if (filters.some((f) => !f.value)) warnings.add("filters");
	warnings.add("defaults");
	return recipe;
}

export function importDashboard(
	raw: string,
	language: Language = "en",
): { recipe: DashboardRecipe; presentation?: DashboardPresentation; warnings: string[] } {
	try {
		if (raw.length > dashboardImportLimit) throw new Error();
		const input: unknown = JSON.parse(raw);
		if (!Predicate.isObject(input)) throw new Error();
		// In valid JSON each colon outside strings introduces one field. A smaller parsed tree
		// means duplicate keys silently replaced an earlier value, even with escaped spellings.
		const fields = inspect(input);
		let encoded = 0;
		for (const [token] of raw.matchAll(/"(?:[^"\\]|\\.)*"|:/g)) if (token === ":") encoded++;
		if (encoded !== fields) throw new Error();
		if ("presentation" in input) {
			const { presentation, ...definition } = input;
			const recipe = portable(definition);
			if (!validPresentation(recipe, presentation)) throw new Error();
			return { recipe, presentation, warnings: [] };
		}
		if ("version" in input || "panels" in input || !("widgets" in input))
			return { recipe: portable(input), warnings: [] };
		const warnings = new Set<Message>();
		const recipe = convert(input, warnings);
		if (recipe) return { recipe, warnings: Array.from(warnings, (key) => message(key, language)) };
	} catch {
		throw new Error(message("invalid", language));
	}
	throw new Error(message("unsupported", language));
}
