import assert from "node:assert/strict";
import { it } from "node:test";
import { dashboardHints } from "../source/dashboard-catalog.ts";
import { dashboardToolAllowed } from "../source/dashboard-tools.ts";

it("offers only metric reads, including namespaced operations", () => {
	for (const name of [
		"vendor.query_metrics",
		"get_service_metrics",
		"query_range",
		"read_timeseries",
		"read_counts",
		"fetch-system-metric-values",
		"readMetricSeries",
		"get_datadog_metric",
	])
		assert.equal(dashboardToolAllowed(name), true, name);
	for (const name of [
		"",
		"read",
		"metrics",
		"get_credentials",
		"query_sql",
		"read_range",
		"fetch_range",
		"get_range",
		"read_users",
		"fetch_url",
		"delete_metrics",
		"reset.read_metrics",
		"vendor.exec.query_range",
		"query_metrics.update",
		"get_metrics_and_clear",
		"read_metrics_write",
		"readMetricsDelete",
		"read_metrics\n",
		"read_ｍetrics",
		"a".repeat(97),
	])
		assert.equal(dashboardToolAllowed(name), false, name);
});

it("reports bounded field hints, not a raw schema, and requires clock fields", () => {
	const shape = {
		type: "object",
		description: "diagnostic",
		properties: {
			start_time: { type: "integer", title: "diagnostic" },
			end: { type: "number", default: 42 },
			secret: { type: "string" },
			nested: { type: "object", properties: { private: { type: "string" } } },
			"unsafe field": { type: "string" },
		},
		required: ["start_time", "end"],
	};
	assert.equal(
		dashboardHints(shape),
		JSON.stringify({
			type: "object",
			properties: { start_time: { type: "integer" }, end: { type: "number" }, nested: { type: "object" } },
			required: ["start_time", "end"],
		}),
	);
	assert.equal(dashboardHints({ ...shape, properties: { end: shape.properties.end } }), undefined);
	assert.equal(
		dashboardHints({
			...shape,
			properties: {
				...shape.properties,
				...Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`key${i}`, { type: "number" }])),
			},
		}),
		undefined,
	);
});
