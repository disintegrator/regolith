// The review page and worker show and use exactly the same fixed template.
export const datadogTool = "get_datadog_metric";
export const mcpLimits = { bytes: 65536, timeoutMs: 10000, buckets: 15, stepMs: 60000 } as const;

// One tag value with exactly one project/instance separator. No escaping, normalization or wildcards.
export function validDatabase(database: string): boolean {
	return (
		typeof database === "string" &&
		database.length <= 96 &&
		/^[a-zA-Z0-9][a-zA-Z0-9_.-]*:[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(database)
	);
}

export function datadogQuery(database: string): string {
	if (!validDatabase(database)) throw new Error("Invalid database ID.");
	return `sum:gcp.cloudsql.database.postgresql.new_connection_count{database_id:${database}}.as_count()`;
}

export const datadogOptions = Object.freeze({
	interval: mcpLimits.stepMs,
	raw_data: true,
	response_format: "timeseries",
	max_tokens: 2000,
	telemetry: Object.freeze({ intent: "Review new database connection counts over a completed time window." }),
} as const);
