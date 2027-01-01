import assert from "node:assert/strict";
import { it } from "node:test";
import { serverConfig } from "../server-factory.ts";

it("accepts only a single canonical Pi thing ID, independently of the HTTPS pilot", () => {
	const id = "01900000-0000-7000-8000-000000000001";
	for (const input of [
		undefined,
		"",
		"alias",
		` ${id}`,
		`${id}\n`,
		`${id},${id}`,
		`https://example.invalid/${id}`,
		id.replace("-7000-", "-0000-"),
	])
		assert.deepEqual(serverConfig("linux", undefined, input), {});
	assert.deepEqual(serverConfig("darwin", undefined, id), { datadogMcpId: id });
	assert.deepEqual(serverConfig("linux", "/tmp/synthetic", id), {
		pilotDirectory: "/tmp/synthetic",
		datadogMcpId: id,
	});
});
