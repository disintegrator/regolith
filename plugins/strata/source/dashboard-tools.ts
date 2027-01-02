// A scope restriction, never proof of read-only behavior. Pi doesn't forward the
// server's annotations. Trust remains a separate person + exact operation decision.
import { datadogTool } from "./datadog-template.ts";

const mutation =
	/^(?:add|alter|apply|append|archive|call|cancel|change|clear|close|command|commit|configure|copy|create|delete|destroy|disable|drop|edit|enable|eval|exec|execute|export|flush|grant|import|insert|install|invoke|kill|load|merge|modify|move|mutate|patch|post|publish|purge|push|put|remove|rename|replace|reset|restart|restore|revoke|run|save|script|send|set|sql|start|stop|submit|sync|truncate|update|upload|upsert|write)$/;

// Permit a provider namespace and common measurement qualifiers, never free-form
// commands or trailing actions. JSON bindings also require typed time boundaries.
export function dashboardToolAllowed(name: string): boolean {
	if (name === datadogTool) return true;
	if (name.length > 96 || !/^[A-Za-z][A-Za-z0-9_.:-]*$/.test(name)) return false;
	const normalized = name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
	if (normalized.split(/[.:_-]/).some((word) => mutation.test(word))) return false;
	const operation = normalized.replace(/^(?:[a-z][a-z0-9_-]{0,31}[.:]){0,2}/, "").replace(/[.-]/g, "_");
	if (operation === "query_range") return true;
	return /^(?:read|get|query|fetch)_(?:(?:service|system|project|database|resource|cluster|host|app|application|custom|historical|raw|cloud|aggregated?)_){0,2}(?:metrics?|counts?|timeseries|time_series|metrics?_(?:series|timeseries|time_series|counts?|values|points|range))(?:_v[1-9][0-9]?)?$/.test(
		operation,
	);
}
