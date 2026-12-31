// Raven on a session's worker, asked by the session's agent: the tools' way to the program, and what ends it: the agents
// losing the machine, the conversation moving elsewhere, and nobody asking any more. It needs a worker with an agent;
// `raven` is the stand-in.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, epochNow, type FolderPath, isChordError } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
	builtInPlugin,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	type TestServer,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { pluginRepository } from "../../../shared/testing.ts";
import { Host } from "../own.ts";
import { standInRaven } from "./stand-in/programs.ts";

const REPOSITORY = await pluginRepository("raven");
/** How long the program stays after its last call: longer than a test, so that nothing ends for want of a caller. */
const grace = (ms: number) => writeFile(join(REPOSITORY, "plugins/raven/pace.ts"), `export const GRACE_MS = ${ms};`);
await grace(60_000);
/** Pi's own plugin that gives the machines: the worker of these tests loads only what is named. */
const ENVIRONMENTS = builtInPlugin("environments");
const raven = await standInRaven();
const [folder, elsewhere] = await Promise.all(
	[1, 2].map(async () => (await realpath(await mkdtemp(join(tmpdir(), "raven-worker-")))) as FolderPath),
);
after(() => Promise.all([folder!, elsewhere!].map((each) => rm(each, { recursive: true, force: true }))));

let server: TestServer;
let machine: MachineId;
let agent: TestHarness;
before(async () => {
	server = await testServer({ plugins: [REPOSITORY, TEST_MODEL_PROVIDER] }, context);
	const things = await thingsStore(server.host, context);
	const device = (await things.placesIn(things.pi, context)).find(({ kind }) => kind === ThisDevice.name);
	machine = device!.thing as MachineId;
});
after(() => server.close(context));
beforeEach(async () => {
	agent = await testHarness(
		server,
		{ plugins: [REPOSITORY, ENVIRONMENTS], settings: "agent thing", location: { machine, folder: folder! } },
		context,
	);
	await agent.held(machine, ({ granted }) => granted.has("work"), within("Work on the machine", context));
});
afterEach(() => agent.close(context));

/** What a script of the agent answers, as the model reads it. */
async function script(code: string): Promise<string> {
	agent.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await agent.ask("Go.", within("the agent's run", context))).status, "done");
	const { text } = agent.results().at(-1)!;
	assert.doesNotMatch(text, /does not exist/);
	return text;
}
const DESCRIBE = "return await tools.regolith__raven__tools__describe_review({});";

it("asks one program where the conversation works, and ends it when the agents lose the machine", async () => {
	const answer = await script(`
		const both = await Promise.all([1, 2].map(() => tools.regolith__raven__tools__describe_review({})));
		const { title, head } = await tools.regolith__raven__tools__open_review({});
		return { described: both.length, title, head };`);
	assert.match(answer, /"described": ?2/);
	assert.match(answer, /"head": ?"the working tree"/);
	const host = await raven.running("host");
	const language = await raven.running("server");
	assert.equal(host.told[0]!["cwd"], folder);
	assert.deepEqual(
		host.told.slice(1).map(({ method }) => method),
		["hello", "describe", "describe", "open"],
	);

	const things = await thingsStore(server.host, context);
	const shown = (on: boolean) =>
		things.setSwitch({ workspace: agent.workspace, item: { kind: "thing", thing: machine }, shown: on }, context);
	await shown(false);
	await Promise.all([host.gone("the host"), language.gone("its language server")]);
	assert.match(await script(DESCRIBE), /doesn't work here now/);
	assert.equal(raven.alive(), 0);
});

it("posts comment replies with individual resolutions and answers follow-ups under notes", async () => {
	const answer = await script(`
		const comments = await tools.regolith__raven__tools__reply_to_comments({ replies: [
			{ comment_id: "a", reply: "Renamed.", resolved: true },
			{ comment_id: "b", reply: "Which version should we support?", resolved: false }
		] });
		const notes = await tools.regolith__raven__tools__reply_to_followups({ replies: [
			{ followup_id: "c", reply: "It runs once." }
		] });
		return { comments: comments.replied, notes: notes.replied };`);
	assert.match(answer, /"comments": ?2/);
	assert.match(answer, /"notes": ?1/);
	assert.deepEqual((await raven.running("host")).told.slice(-2), [
		{
			method: "reply_to_comments",
			input: {
				replies: [
					{ id: "a", body: "Renamed.", resolved: true },
					{ id: "b", body: "Which version should we support?", resolved: false },
				],
			},
		},
		{ method: "reply", input: { replies: [{ id: "c", body: "It runs once." }] } },
	]);
});

it("follows the conversation to another folder and ends the program it left", async () => {
	await script(DESCRIBE);
	const host = await raven.running("host");
	await script(`
		await tools.pi__sessions__session__configure({ location: { folder: ${JSON.stringify(elsewhere)} } });
		${DESCRIBE}`);
	await host.gone("the program of the folder it left");
	assert.equal((await raven.running("host")).told[0]!["cwd"], elsewhere);
});

it("ends the program with the worker", async () => {
	await script(DESCRIBE);
	const host = await raven.running("host");
	await agent.restart(context);
	await host.gone("the host");
});

it("ends the program a moment after its last call", async () => {
	await grace(50);
	await server.apply(context);
	await agent.reload(context);
	const host = raven.running("host");
	const from = epochNow();
	await script(DESCRIBE);
	await (await host).gone("the host");
	assert.ok(epochNow() - from >= 50);
});

/** Asks `Host` where the session's main conversation works, or is said to. */
const ask = (host: TestHarness["host"], at = folder!) =>
	host.root(
		async (ctx) =>
			(await ctx.get(Host, { session: agent.session, conversation: ROOT_CONVERSATION, machine, folder: at })).call(
				{ method: "open", input: {} },
				ctx,
			),
		within("Host's answer", context),
	);

it("answers the plugin's server, on a worker that has only just started, and only where the conversation works", async () => {
	assert.deepEqual(await server.workers(context), {}, "no worker of the server's runs yet");
	const host = raven.running("host");
	assert.equal(((await ask(server.host)) as { title: string }).title, "A stand-in review");
	await assert.rejects(ask(server.host, elsewhere), /doesn't work here now/);
	await assert.rejects(ask(agent.host), (thrown) => isChordError(thrown, "forbidden"));
	await (await host).gone("the host");
});
