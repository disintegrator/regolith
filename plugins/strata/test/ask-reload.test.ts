// A lost acknowledgement in a disposable Pi. The session runs only the local scripted test provider.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	ids,
	openPage,
	type OpenedPage,
	owner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { pluginRepository } from "../../../shared/testing.ts";
import { type BoardId, BoardKind, BoardView } from "../contract.ts";

const repository = await pluginRepository("strata");
// Drop only the acknowledgement, after Pi has actually accepted the native submission. No fixture in
// production code. Reloading replaces the whole document and its test flag, not just a React component.
const source = join(repository, "plugins/strata/ask-agent.tsx");
const original = await readFile(source, "utf8");
const cleanup = "if (posted.read() === request) posted.remove();";
assert.ok(original.includes(cleanup));
await writeFile(
	source,
	original.replace(cleanup, `if (globalThis.loseAck) throw new Error("Lost acknowledgement"); ${cleanup}`),
);
let page: OpenedPage;
before(async () => {
	page = await openPage(
		{ plugins: [repository, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP, idleMs: 60000 },
		context,
	);
});
after(async () => page?.close(context));

it("requires fresh confirmation after reload and reuses the submitted question from either the draft or its posted comment", async () => {
	const { server, browser, as } = page;
	const places = await thingsStore(server.host, context);
	const by = { kind: "person", person: as.person } as const;
	const provider = await testModelProvider(
		server,
		{ by: as, workspace: places.pi, script: ["Synthetic answer."] },
		context,
	);
	const session = sessionOf(
		await places.makeWorkspace(
			{
				workspace: places.pi,
				by,
				kind: SessionWorkspace.name,
				name: "Review",
				input: { model: { provider, model: ids.model("faux-1"), thinking: "off" }, location: null },
			},
			context,
		),
	);
	const thing = (await places.make(
		{ workspace: session, kind: BoardKind.name, by, name: "Example", input: {} },
		context,
	)) as BoardId;
	const client = await server.client(as, context);
	const review = () =>
		client.root(
			async (ctx) => {
				const board = await ctx.get(BoardKind.contract, { workspace: session, thing });
				const capture = board.manifest!.value.latest!;
				return { capture, review: (await board.review!({ capture }, ctx))! };
			},
			within("the frozen discussion", context),
		);
	const { capture, review: initial } = await review();
	const anchor = initial.anchors[0].id;
	const send = "[data-strata-confirm-ask]";
	const choose = async (selector: string) => {
		await browser.click(selector);
		await browser.click("[data-strata-ask-destination]");
		await browser.click(`[data-pick-option="${session}"]`);
		await browser.wait(
			`document.querySelector('${send}')?.disabled || document.querySelector('${send}')?.getAttribute('aria-disabled')==='true'`,
		);
	};
	const confirm = async () => {
		await browser.click("[data-strata-ask-consent]");
		await browser.click(send);
	};
	const pending = `Object.keys(localStorage).filter(key=>key.includes('regolith.strata.pending-ask'))`;
	const draft = "textarea[data-strata-comment]";
	const text = "Private draft for a bounded test";
	await page.open(`/at/w/${session}/t/${thing}/-/capture/${capture}/anchor/${anchor}?view=${BoardView}`);
	await browser.type(draft, text);
	await choose('[data-strata-ask=""]');
	await browser.evaluate("globalThis.loseAck=true");
	await confirm();
	await browser.wait(`document.body.innerText.includes('Delivery not confirmed')`);
	const first = (await review()).review;
	assert.equal(first.threads.length, 1);
	assert.equal(first.questions?.length, 1);
	const records = await browser.evaluate<string[]>(`${pending}.map(key=>JSON.parse(localStorage.getItem(key)).value)`);
	assert.equal(records.length, 2);
	assert.ok(records.every((id) => id === records[0] && /^[a-f0-9-]{36}$/.test(id)));
	await browser.reload();
	await browser.wait(`document.querySelector('${draft}')?.value===${JSON.stringify(text)}`);
	assert.equal(await browser.evaluate(`globalThis.loseAck===undefined && !document.querySelector('${send}')`), true);
	await choose("[data-strata-thread] [data-strata-ask]");
	assert.match(await browser.text(send), /Retry same request/);
	await confirm();
	await browser.wait(`document.body.innerText.includes('Request submitted to Pi')`);
	const last = (await review()).review;
	assert.deepEqual(last.questions, first.questions);
	assert.equal(last.threads.length, 1);
	assert.equal(await browser.evaluate(`${pending}.length`), 0);
	assert.equal(await browser.evaluate(`document.querySelector('${draft}')?.value`), "");
	const entries = await client.root(
		async (ctx) => {
			const conversation = await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN });
			return (await conversation.entries!({ limit: 100 }, ctx)).items as EntryRecord[];
		},
		within("one native turn", context),
	);
	assert.equal(entries.filter((item) => item.kind === INPUT_ENTRY).length, 1);
	await browser.reload();
	await choose("[data-strata-thread] [data-strata-ask]");
	assert.match(await browser.text(send), /Send request/);
	assert.deepEqual(browser.errors, []);
});
