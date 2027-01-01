// Shared description of the single local read. The transport stays on the server.
export const limits = {
	source: "local.v1",
	operation: "event-count.v1",
	bytes: 1024,
	timeoutMs: 2000,
	buckets: 15,
	stepMs: 60000,
} as const;

export const endpoint = { method: "GET", path: "/v1/event-count" } as const;
