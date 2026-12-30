// Who gets to review: checked where a page holds the review and where its frame loads, on a whole server, since the
// session's rights and the machine's come from two plugins of Pi's. No Raven runs here.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	isChordError,
	type PiRoamPrincipal,
	sessionOf,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	person,
	type TestServer,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { framePath } from "../frame.ts";
import { Host, Pane, type Where } from "../own.ts";

// Here, not in `before`: what is made there is gone before a session's worker loads it.
const REPOSITORY = await pluginRepository("raven");
const folder = await mkdtemp(join(tmpdir(), "raven-access-"));
after(() => rm(folder, { recursive: true, force: true }));

let server: TestServer;
let session: WorkspaceId;
let where: Where;
before(async () => {
	server = await testServer({ plugins: [REPOSITORY] }, context);
	const things = await thingsStore(server.host, context);
	const by = await owner(server, context);
	const device = (await things.placesIn(things.pi, context)).find(({ kind }) => kind === ThisDevice.name);
	assert.ok(device !== undefined);
	session = await things.makeWorkspace(
		{
			kind: SessionWorkspace.name,
			workspace: things.pi,
			name: "Work",
			input: { location: { kind: "folder", location: { machine: device.thing, folder } } },
			by: { kind: "person", person: by.person },
		},
		context,
	);
	where = {
		session: sessionOf(session),
		conversation: "1" as ConversationKey,
		// A thing of `ThisDevice`, which is a machine.
		machine: device.thing as string as MachineId,
		folder: ids.folder(folder),
	};
});
after(() => server.close(context));

/** How the review lets `principal` in: its words where it doesn't. */
async function lets(principal: PiRoamPrincipal, at = where): Promise<string> {
	const client = await server.client(principal, context);
	return client.root(async (ctx) => {
		try {
			(await ctx.get(Pane, at)).release();
			return "in";
		} catch (error) {
			assert.ok(isChordError(error, "forbidden"), String(error));
			return error.message;
		}
	}, context);
}

const loads = async (principal: PiRoamPrincipal) => {
	const headers = { authorization: `Bearer ${server.token(principal)}` };
	return (await fetch(`http://127.0.0.1:${server.port}${framePath(where)}`, { headers })).status;
};

it("lets in a person who may send to the session and use the machine", async () => {
	assert.equal(await lets(await owner(server, context)), "in");
});

it("keeps out who may only read the session, who may not use the machine, and who has no role", async () => {
	const viewer = await person(server, { name: "Vic", in: [session], role: "viewer" }, context);
	assert.match(await lets(viewer), /Send on the session/);
	assert.equal(await loads(viewer), 403);
	const participant = await person(server, { name: "Pat", in: [session], role: "participant" }, context);
	assert.match(await lets(participant), /Use on the machine/);
	assert.equal(await loads(participant), 403);
	const outsider = await person(server, { name: "Olaf" }, context);
	assert.match(await lets(outsider), /Send on the session/);
	assert.equal(await loads(outsider), 403);
});

it("takes the review from a person who may no longer send", async () => {
	const things = await thingsStore(server.host, context);
	const eve = await person(server, { name: "Eve", in: [things.pi], role: "editor" }, context);
	const client = await server.client(eve, context);
	await client.root(async (ctx) => {
		const pane = await ctx.get(Pane, where);
		const party = { kind: "person", person: eve.person } as const;
		const by = { kind: "person", person: (await owner(server, context)).person } as const;
		await things.setRole({ workspace: things.pi, party, role: "viewer", source: by, by }, context);
		await until(pane.state, ({ kind }) => kind !== "live", within("the loss of the review", ctx));
		await assert.rejects(pane.prepare({ decision: "approved", changeSetId: "c1" }, ctx), (error) =>
			isChordError(error, "forbidden"),
		);
	}, context);
});

it("knows no machine by a name every object has", async () => {
	const at = { ...where, machine: "constructor" as MachineId };
	assert.match(await lets(await owner(server, context), at), /Use on the machine/);
});

it("runs no program of the repository's because the frame asks", async () => {
	const client = await server.client(await owner(server, context), context);
	await client.root(async (ctx) => {
		const pane = await ctx.get(Pane, where);
		const input = { method: "lsp.trust", input: { changeSetId: "c1", allowed: true } };
		await assert.rejects(pane.call({ method: "rpc", input }, ctx), /for the person to answer/);
	}, context);
});

it("keeps everyone, the owner too, from Raven's program itself", async () => {
	const client = await server.client(await owner(server, context), context);
	await client.root(
		(ctx) => assert.rejects(ctx.get(Host, where), (error) => isChordError(error, "forbidden")),
		context,
	);
});
