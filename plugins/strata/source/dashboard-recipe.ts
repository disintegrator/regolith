// The portable document contains logical aliases only. A binding belongs to one person on one board.
import { arr, checkValue, lit, obj, oneOf, opt, SessionId, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { safeFormula } from "./dashboard-formula.ts";
import { dashboardToolAllowed } from "./dashboard-tools.ts";
import { datadogTool } from "./datadog-template.ts";
import { Key, Unit } from "../model.ts";

export const dashboardLimits = {
	panels: 16,
	panelSeries: 100,
	panelSamples: 6_000,
	series: 512,
	samples: 24_576,
	stepMs: 60_000,
} as const;
const title = str({ min: 1, max: 120, pattern: "\\S" });
const identifier = str({ min: 1, max: 32, pattern: "^[a-zA-Z_][a-zA-Z0-9_]*$" });
const path = str({ max: 256 });
export const DashboardFilter = obj({ name: identifier, label: title, value: Key });
export type DashboardFilter = Static<typeof DashboardFilter>;
export const DashboardQuery = union([
	obj({
		kind: lit("json"),
		args: str({ min: 2, max: 8192 }),
		series: opt(path),
		rows: path,
		time: path,
		value: path,
		label: opt(path),
		timestamp: oneOf("ms", "s", "iso"),
	}),
	obj({
		kind: lit("datadog"),
		query: str({ min: 1, max: 2048, pattern: "\\S" }),
		formula: opt(str({ min: 1, max: 512, pattern: "\\S" })),
	}),
]);
export type DashboardQuery = Static<typeof DashboardQuery>;
export const DashboardPanel = obj({
	id: str({ min: 1, max: 93, pattern: "^[a-zA-Z0-9_.:-]+$" }),
	source: identifier,
	title,
	description: opt(str({ max: 400 })),
	group: opt(title),
	display: oneOf("line", "points", "value"),
	unit: Unit,
	aggregation: oneOf(
		"p50",
		"p75",
		"p90",
		"p95",
		"p99",
		"avg",
		"min",
		"max",
		"sum",
		"count",
		"last",
		"rate",
		"difference",
		"ratio",
	),
	query: DashboardQuery,
});
export type DashboardPanel = Static<typeof DashboardPanel>;
const filtersSchema = arr(DashboardFilter, { max: 8 });
export const DashboardRecipe = obj({
	version: lit(1),
	title,
	minutes: oneOf(15, 30, 60),
	refresh: oneOf(0, 60, 300),
	filters: filtersSchema,
	panels: arr(DashboardPanel, { min: 1, max: dashboardLimits.panels }),
});
export type DashboardRecipe = Static<typeof DashboardRecipe>;
export const DashboardSource = obj({
	alias: identifier,
	source: Key,
	tool: str({ min: 1, max: 128, pattern: "^[a-zA-Z0-9_.:-]+$" }),
	fingerprint: Key,
});
export type DashboardSource = Static<typeof DashboardSource>;
export const DashboardBinding = obj({
	recipe: DashboardRecipe,
	session: SessionId,
	bindings: arr(DashboardSource, { min: 1, max: dashboardLimits.panels }),
});
export type DashboardBinding = Static<typeof DashboardBinding>;

const endpoints = ["from", "to", "fromIso", "toIso", "fromSeconds", "toSeconds"];
const reserved = new Set([...endpoints, "stepMs"]);
const safeName = (name: string) => !Object.hasOwn(Object.prototype, name) && name !== "prototype";
export const safeText = (text: string) =>
	text.isWellFormed() &&
	!/[\p{Cc}\p{Cf}]|:\/\/|\b(?:bearer|basic)\s+\S+|-----BEGIN |(?:password|passwd|secret|token|(?:api|app|access|private)[_-]?key|authorization|cookie|credential)\s*[:=]/iu.test(
		text,
	);
export const safeKey = (name: string) =>
	safeName(name) &&
	!/(?:auth|cookie|header|token|secret|password|passwd|credential|apikey|accesskey|privatekey|appkey|url|uri|endpoint|proxy)/i.test(
		name.replace(/[-_]/g, ""),
	);
export function safePath(value: string) {
	const parts = value.split(".");
	return parts.length <= 12 && parts.every((key) => /^[a-zA-Z0-9_-]{1,64}$/.test(key) && safeKey(key));
}
export function validFilters(filters: readonly DashboardFilter[]) {
	return (
		checkValue(filtersSchema, filters) === undefined &&
		new Set(filters.map((f) => f.name)).size === filters.length &&
		filters.every((f) => safeKey(f.name) && !reserved.has(f.name) && safeText(f.label) && safeText(f.value))
	);
}
function template(text: string, filters: readonly DashboardFilter[], generic = false) {
	if (!safeText(text)) return false;
	const rest = text.replace(
		/\$\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g,
		(_, name: string) => filters.find((f) => f.name === name)?.value ?? "$",
	);
	return (
		!rest.includes("$") &&
		safeText(rest) &&
		(!generic ||
			(/^[a-zA-Z0-9_.:, /-]+$/.test(rest) &&
				!/(?:\/\/|--|\b(?:select|insert|update|delete|alter|drop|truncate|grant|revoke|union|exec|eval|javascript|data|file|shell|script)\b\s*[: ])/i.test(
					rest,
				)))
	);
}
// Only the named top-level window parameters can consume clock placeholders.
export function clockField(key: string) {
	const field = key.replaceAll("_", "");
	if (/^(?:from|start)(?:time)?(?:ms|iso|seconds)?$/i.test(field)) return "from";
	if (/^(?:to|end)(?:time)?(?:ms|iso|seconds)?$/i.test(field)) return "to";
	if (/^(?:step|interval)(?:ms)?$/i.test(field)) return "stepMs";
	return undefined;
}
export function validArguments(args: string, filters: readonly DashboardFilter[]) {
	const times: string[] = [];
	let nodes = 0;
	function visit(value: unknown, depth: number, key = ""): boolean {
		if (depth > 12 || ++nodes > 512) return false;
		const field = clockField(key);
		if (field) {
			if (depth !== 1 || typeof value !== "string" || !value.startsWith("${") || !value.endsWith("}")) return false;
			const name = value.slice(2, -1);
			if (!reserved.has(name) || !name.startsWith(field)) return false;
			const suffix = key
				.replaceAll("_", "")
				.match(/(ms|iso|seconds)$/i)?.[0]
				.toLowerCase();
			if (suffix && (suffix === "ms" ? name !== field : name.toLowerCase() !== field + suffix)) return false;
			if (name !== "stepMs") times.push(name);
			return true;
		}
		if (typeof value === "string") return template(value, filters, true);
		if (Array.isArray(value)) return value.every((v) => visit(v, depth + 1));
		if (value !== null && typeof value === "object")
			return Object.entries(value).every(
				([key, v]) =>
					/^[a-zA-Z0-9_-]{1,64}$/.test(key) &&
					safeKey(key) &&
					!/(?:sql|query|script|command|code|exec|expression|program|payload|shell|action|method|operation|mutation|prompt|instruction|body)/i.test(
						key,
					) &&
					visit(v, depth + 1, key),
			);
		return typeof value !== "number" || Number.isFinite(value);
	}
	try {
		if (new TextEncoder().encode(args).length > 8192) return false;
		const root: unknown = JSON.parse(args);
		// Allow indentation but reject duplicate keys, lossy numbers, and alternative escape spellings.
		const compact = args.replace(/"(?:[^"\\]|\\.)*"|\s+/g, (part) => (part.startsWith('"') ? part : ""));
		if (JSON.stringify(root) !== compact) return false;
		return (
			root !== null &&
			typeof root === "object" &&
			!Array.isArray(root) &&
			visit(root, 0) &&
			times.length === 2 &&
			["", "Iso", "Seconds"].some((s) => times.includes(`from${s}`) && times.includes(`to${s}`))
		);
	} catch {
		return false;
	}
}
export function validPanel(value: unknown, filters: readonly DashboardFilter[]): value is DashboardPanel {
	if (checkValue(DashboardPanel, value) !== undefined || !validFilters(filters)) return false;
	const panel = value as DashboardPanel;
	if (
		!safeName(panel.id) ||
		!safeName(panel.source) ||
		!safeText(panel.title) ||
		!safeText(panel.description ?? "") ||
		!safeText(panel.group ?? "")
	)
		return false;
	const q = panel.query;
	if (q.kind === "datadog") return template(q.query, filters) && (q.formula === undefined || safeFormula(q.formula));
	return (
		(q.series === undefined || q.series === "" || safePath(q.series)) &&
		(q.rows === "" || safePath(q.rows)) &&
		safePath(q.time) &&
		safePath(q.value) &&
		q.time !== q.value &&
		(q.label === undefined || safePath(q.label)) &&
		validArguments(q.args, filters)
	);
}
export function validRecipe(value: unknown): value is DashboardRecipe {
	if (checkValue(DashboardRecipe, value) !== undefined) return false;
	const recipe = value as DashboardRecipe;
	// One logical source binds one tool. A mixed dashboard must give the two adapters different aliases.
	const adapters = new Map(recipe.panels.map((panel) => [panel.source, panel.query.kind]));
	return (
		new TextEncoder().encode(JSON.stringify(recipe)).length <= 131072 &&
		safeText(recipe.title) &&
		new Set(recipe.panels.map((p) => p.id)).size === recipe.panels.length &&
		recipe.panels.every((p) => adapters.get(p.source) === p.query.kind && validPanel(p, recipe.filters))
	);
}
export function validBinding(value: unknown): value is DashboardBinding {
	if (checkValue(DashboardBinding, value) !== undefined) return false;
	const { recipe, bindings, session } = value as DashboardBinding;
	if (!validRecipe(recipe)) return false;
	const aliases = new Set(recipe.panels.map((p) => p.source));
	return (
		session.length > 0 &&
		session.length <= 96 &&
		bindings.every((b) => dashboardToolAllowed(b.tool) && aliases.delete(b.alias)) &&
		aliases.size === 0 &&
		recipe.panels.every(
			(p) => (p.query.kind === "datadog") === (bindings.find((b) => b.alias === p.source)?.tool === datadogTool),
		)
	);
}

// Never extend the v1 recipe in place: it is part of old board and worker contracts.
// Presentation consumes already reviewed queries. It cannot add calls or confer access.
export const DashboardView = obj({
	id: str({ min: 1, max: 93, pattern: "^[a-zA-Z0-9_.:-]+$" }),
	title,
	description: opt(str({ max: 400 })),
	group: opt(title),
	display: oneOf("line", "points", "value"),
	unit: Unit,
	operation: oneOf("overlay", "sum", "difference", "ratio", "percent"),
	inputs: arr(Key, { min: 1, max: dashboardLimits.panels }),
	align: opt(oneOf("label", "singleton")),
});
export type DashboardView = Static<typeof DashboardView>;
export const DashboardSourceHint = obj({ alias: identifier, server: title, tool: Key });
export type DashboardSourceHint = Static<typeof DashboardSourceHint>;
const viewList = arr(DashboardView, { min: 1, max: dashboardLimits.panels });
export const DashboardPresentation = obj({
	views: opt(viewList),
	sourceHints: opt(arr(DashboardSourceHint, { max: dashboardLimits.panels })),
});
export type DashboardPresentation = Static<typeof DashboardPresentation>;

/** Also usable while editing, before a query or its filter values are complete. */
export function validViews({
	panels,
	views,
}: Pick<DashboardRecipe, "panels"> & Pick<DashboardPresentation, "views">): boolean {
	if (views === undefined) return true;
	if (checkValue(viewList, views) !== undefined || new Set(views.map((v) => v.id)).size !== views.length) return false;
	const units = new Map(panels.map((p) => [p.id, p.unit]));
	const used = new Set<string>();
	if (units.size !== panels.length || units.size > dashboardLimits.panels) return false;
	for (const view of views) {
		const { operation, inputs } = view;
		if (
			!safeName(view.id) ||
			!safeText(view.title) ||
			!safeText(view.description ?? "") ||
			!safeText(view.group ?? "")
		)
			return false;
		if (new Set(inputs).size !== inputs.length) return false;
		if (operation !== "overlay" && (operation === "sum" ? inputs.length < 2 : inputs.length !== 2)) return false;
		const unit = units.get(inputs[0]!);
		if (unit === undefined || inputs.some((id) => units.get(id) !== unit)) return false;
		if (view.unit !== (operation === "ratio" ? "scalar" : operation === "percent" ? "%" : unit)) return false;
		for (const id of inputs) used.add(id);
	}
	// No hidden reads. Multiple views may use the same input, but none can name another view as an input.
	return used.size === units.size;
}

// Names are hints for a human-visible match, never an address, thing ID or credential.
function serverName(name: string) {
	return (
		safeText(name) &&
		name.trim() === name &&
		/^[\p{L}\p{N}][\p{L}\p{N} ._()-]*$/u.test(name) &&
		!/(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|[a-f0-9]{24,}|\b\d{1,3}(?:\.\d{1,3}){3}\b)/i.test(name)
	);
}
export function validPresentation(recipe: DashboardRecipe, value: unknown): value is DashboardPresentation {
	if (checkValue(DashboardPresentation, value) !== undefined) return false;
	const { views, sourceHints = [] } = value as DashboardPresentation;
	if (new TextEncoder().encode(JSON.stringify(value)).length > 32768 || !validViews({ panels: recipe.panels, views }))
		return false;
	const aliases = new Set<string>();
	for (const { alias, server, tool } of sourceHints) {
		const input = recipe.panels.find((p) => p.source === alias);
		if (
			!input ||
			aliases.has(alias) ||
			!serverName(server) ||
			!dashboardToolAllowed(tool) ||
			(input.query.kind === "datadog") !== (tool === datadogTool)
		)
			return false;
		aliases.add(alias);
	}
	return true;
}
