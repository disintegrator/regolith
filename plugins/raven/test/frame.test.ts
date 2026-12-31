import assert from "node:assert/strict";
import { it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { frameHeaders, pathOf, whereOf } from "../frame.ts";

const where = {
	session: ids.session("s1"),
	conversation: "1" as ConversationKey,
	machine: ids.thing("m1") as string as MachineId,
	folder: ids.folder("/home/anna/a b/größe#1"),
};

it("reads back from the address what it was made of", () => {
	const [session, conversation, machine, folder] = pathOf("frame", where).split("/").slice(-4).map(decodeURIComponent);
	assert.deepEqual(whereOf({ session, conversation, machine, folder }), where);
	assert.equal(whereOf({ session, conversation, machine }), undefined);
});

it("serves the page without a network, without Pi's origin, and into Pi's page alone", () => {
	const policy = frameHeaders(undefined)["Content-Security-Policy"] ?? "";
	assert.match(policy, /default-src 'none'/);
	assert.match(policy, /script-src 'unsafe-inline' 'wasm-unsafe-eval';/);
	assert.doesNotMatch(policy, /'unsafe-eval'/);
	assert.match(policy, /form-action 'none'/);
	assert.match(policy, /sandbox allow-scripts allow-forms;/);
	assert.match(policy, /frame-ancestors 'self'$/);
	assert.doesNotMatch(policy, /https?:|connect-src|allow-same-origin/);
});
