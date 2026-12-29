import assert from "node:assert/strict";
import { hostname } from "node:os";
import { after, before, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	isChordError,
	type PiRoamPrincipal,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { owner, person, type TestServer, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { Device } from "../contract.ts";

let server: TestServer;
let pi: WorkspaceId;
before(async () => {
	server = await testServer({ plugins: [await pluginRepository("vscode")] }, context);
	pi = (await thingsStore(server.host, context)).pi;
});
after(() => server.close(context));

async function factsFor(principal: PiRoamPrincipal) {
	const client = await server.client(principal, context);
	return client.root(async (ctx) => {
		const device = await ctx.get(Device, { workspace: pi });
		return until(device.facts, () => true, within("the facts", ctx));
	}, context);
}

it("tells who may use This device its host name", async () => {
	assert.equal((await factsFor(await owner(server, context))).hostname, hostname());
	const editor = await person(server, { name: "Eve", in: [pi], role: "editor" }, context);
	assert.equal((await factsFor(editor)).hostname, hostname());
});

it("tells who only sees it the system, not the name", async () => {
	const viewer = await person(server, { name: "Vic", in: [pi], role: "viewer" }, context);
	const facts = await factsFor(viewer);
	assert.equal(facts.hostname, null);
	assert.notEqual(facts.system, "other");
});

it("tells someone without a role there nothing", async () => {
	await assert.rejects(factsFor(await person(server, { name: "Olaf" }, context)), (thrown) =>
		isChordError(thrown, "forbidden"),
	);
});
