// What the tests of the server's part start from: a whole server with a session that works in a folder.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import type { Where } from "../own.ts";

// Here, not in a test's `before`: what is made there is gone before a session's worker loads it.
const REPOSITORY = await pluginRepository("raven");
const folder = await realpath(await mkdtemp(join(tmpdir(), "raven-reviewed-")));
after(() => rm(folder, { recursive: true, force: true }));

/** Started in a file's `before`, which closes `server` in its `after`. `session` works at `where`. */
export async function reviewServer() {
	const server = await testServer({ plugins: [REPOSITORY] }, context);
	const things = await thingsStore(server.host, context);
	const by = await owner(server, context);
	const device = (await things.placesIn(things.pi, context)).find(({ kind }) => kind === ThisDevice.name);
	assert.ok(device !== undefined);
	const session = await things.makeWorkspace(
		{
			kind: SessionWorkspace.name,
			workspace: things.pi,
			name: "Work",
			input: { location: { kind: "folder", location: { machine: device.thing, folder } } },
			by: { kind: "person", person: by.person },
		},
		context,
	);
	const where: Where = {
		session: sessionOf(session),
		conversation: "1" as ConversationKey,
		// A thing of `ThisDevice`, which is a machine.
		machine: device.thing as string as MachineId,
		folder: ids.folder(folder),
	};
	return { server, things, session, where };
}
