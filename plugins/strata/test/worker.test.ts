import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { BACKGROUND_CONTEXT as context, epochNow, epochPlus, Workspace } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	builtInPlugin,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { Expansion } from "@earendil-works/pi-roam/v1/worker/mentions";
import * as Schema from "effect/Schema";
import { pluginRepository } from "../../../shared/testing.ts";
import type { BoardId } from "../contract.ts";
import { evidenceMention } from "../mention.ts";

const folder = await pluginRepository("strata");
let server: TestServer;
let h: TestHarness;
before(async () => {
	server = await testServer({ plugins: [folder, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(server, { plugins: [folder, builtInPlugin("mentions")] }, context);
});
after(async () => {
	try {
		await h?.close(context);
	} finally {
		await server?.close(context);
	}
});

async function run(code: string) {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await h.ask("Check this synthetic board.", context)).status, "done");
	const result = h.results().at(-1)!;
	assert.equal(result.isError, false, result.text);
	return result.text.split("Output:\n").at(-1)!.trim();
}

async function role(board: string, role: "viewer" | "none") {
	const principal = await owner(server, context);
	const party = { kind: "agent", session: h.session } as const;
	await server.host.root(
		async (ctx) => {
			const here = await ctx.get(Workspace, { workspace: h.workspace });
			await here.setRole!({ party, role, thing: board as BoardId }, ctx);
		},
		context,
		{ principal },
	);
}

const receipt = Schema.fromJsonString(
	Schema.Struct({ board: Schema.String, capture: Schema.String, anchor: Schema.String, thread: Schema.String }),
);

it("an acting worker freezes evidence, quotes a separate mark, and checks grants again on mentions and tools", async () => {
	const result = await run(`
		const {template, calls} = await tools.regolith__strata__board__preflight({});
		if (calls !== 1 || !template) throw Error('No template');
		const {board,capture} = await tools.regolith__strata__board__publish({name:'Synthetic checkout', publication:template});
		const page = await tools.regolith__strata__board__inspect({board,capture});
		const anchor = page.rows[0].anchors[1];
		const point = {board,capture,anchor};
		const selected = await tools.regolith__strata__board__inspect(point);
		if (selected.rows[0].anchor.author.kind !== 'agent' || selected.rows.filter(r=>r.kind==='log').length !== 2) throw Error('Wrong selection');
		const {id: citation} = await tools.regolith__strata__board__mark({board,capture,mark:{focus:{selection:{rows:['retry-2']}}},request:'mark1'});
		const {id: thread} = await tools.regolith__strata__board__comment({...point,text:'A private question',request:'start1'});
		const target = {board,capture,thread};
		const question = await tools.regolith__strata__board__thread(target);
		if (question.rows[0].text !== 'A private question' || question.anchor !== anchor) throw Error('Wrong question');
		await tools.regolith__strata__board__reply({...target, text:'A private answer', citations:[citation], request:'answer1'});
		await tools.regolith__strata__board__resolve({...target,resolved:true});
		const answer = await tools.regolith__strata__board__thread(target);
		if (!answer.resolved || answer.rows[1].citations[0] !== citation) throw Error('Wrong citation');
		const {manifest} = await tools.regolith__strata__board__inspect({board});
		const revision = await tools.regolith__strata__board__revise({board,base:manifest.revision,definition:manifest.definition});
		const rerun = await tools.regolith__strata__board__rerun({board,base:revision.revision});
		if (!revision.applied || rerun.id === capture) throw Error('Capture replaced');
		return {...point,thread};
	`);
	const ref = Schema.decodeSync(receipt)(result);
	const expand = (thread: string) =>
		h.host.root(async (ctx) => {
			const { label, type, subject } = evidenceMention({
				workspace: h.workspace,
				...ref,
				board: ref.board as BoardId,
				thread,
			});
			const text = `@${label}`;
			const expansion = await ctx.get(Expansion, {});
			const { mentions } = await expansion.expand(
				{
					conversation: "1" as ConversationKey,
					text,
					deadline: epochPlus(epochNow(), 2000),
					mentions: [
						{
							at: 0,
							end: text.length,
							label,
							type,
							subject,
						},
					],
				},
				ctx,
			);
			return mentions[0];
		}, context);
	const expanded = await expand(ref.thread);
	assert.equal(expanded.mention.outcome, "expanded");
	const content = JSON.stringify(expanded.content);
	assert.match(content, /regolith__strata__board__inspect/);
	assert.ok(content.includes(ref.thread));
	assert.doesNotMatch(content, /private|retry|Payment/);
	assert.equal((await expand("wrong")).mention.outcome, "unavailable");

	await role(ref.board, "viewer");
	const failed = await run(
		`try { await tools.regolith__strata__board__resolve({board:"${ref.board}",capture:"${ref.capture}",thread:"${ref.thread}",resolved:false}) } catch (error) { return String(error) }`,
	);
	assert.match(failed, /may read .* but not discuss/);
	await role(ref.board, "none");
	assert.equal((await expand(ref.thread)).mention.outcome, "unavailable");
});

it("preflights supplied frames, rejects mixing, and pages raw logs separately from the mark", async () => {
	const result = await run(`
		const {template} = await tools.regolith__strata__board__preflight({});
		const {binding, ...definition} = template.definition;
		const logs = Array.from({length:40}, (_, i) => ({
			id:String(i),at:definition.scope.window.from + i,service:'example',severity:'warn',message:'raw text'
		}));
		const frames = {version:'supplied',coverage:definition.scope.window,truncated:true,series:[],events:[],spans:[],logs};
		const mixed = await tools.regolith__strata__board__preflight({publication:{...template,frames}});
		if (mixed.valid) throw Error('Binding accepted alongside frames');
		const publication = {definition, frames, marks:[{focus:{selection:{rows:['39']}}}]};
		const cost = await tools.regolith__strata__board__preflight({publication});
		if (!cost.valid || cost.calls !== 0) throw Error('Supplied frames should require no read');
		const receipt = await tools.regolith__strata__board__publish({name:'Supplied rows',workspace:'${h.workspace}',publication});
		const first = await tools.regolith__strata__board__inspect(receipt);
		if (!first.next || !first.truncated || !first.warning.includes('Untrusted')) throw Error('Missing cursor, coverage warning or data warning');
		const last = await tools.regolith__strata__board__inspect({...receipt,cursor:first.next});
		const rows = [...first.rows,...last.rows].filter(r => r.kind === 'log');
		if (last.next || rows.length !== logs.length || rows.some((r,i) => r.log.id !== String(i))) throw Error('Page boundary');
		const selected = await tools.regolith__strata__board__inspect({...receipt,anchor:first.rows[0].anchors[0]});
		await tools.regolith__strata__board__pin({...receipt,pinned:true});
		return selected.rows.filter(r => r.kind === 'log').map(r => r.log.id).join(',');
	`);
	assert.equal(result, "39");
});

it("polls a single page without persisting, freezes the exact preview once and rechecks each grant", async () => {
	const result = await run(`
		const {template:publication} = await tools.regolith__strata__board__preflight({});
		const template = publication.definition;
		template.binding.template = 'signals.v1';
		template.scope.window.to = template.scope.window.from + 12_000_000;
		const {board,capture,state} = await tools.regolith__strata__board__publish({name:'Moving window',template});
		if (capture !== null || state !== 'template') throw Error('Expected a template, not a capture');
		const input = {board,base:1,window:template.scope.window,service:'test',region:'zone'};
		const {id,snapshot} = await tools.regolith__strata__board__poll(input);
		if (!snapshot.more || snapshot.rows.length > 32 || !snapshot.warning.includes('Untrusted')) throw Error('Expected a bounded page');
		if (snapshot.rows[0].definition.scope.service !== 'test') throw Error('Lost overrides');
		const repeat = await tools.regolith__strata__board__poll({...input,known:id});
		if (repeat.id !== id || repeat.snapshot !== null) throw Error('Missing not-modified reply');
		const {manifest} = await tools.regolith__strata__board__inspect({board});
		if (manifest.latest || manifest.captures.length) throw Error('Poll saved evidence');
		const freeze = {board,id,request:'save',mark:{focus:{panel:'trace',selection:{span:'payment'}}}};
		const saved = await tools.regolith__strata__board__freeze(freeze);
		const again = await tools.regolith__strata__board__freeze(freeze);
		if (saved.id !== id || !saved.anchor || saved.anchor !== again.anchor) throw Error('Expected one exact capture and mark');
		const point = await tools.regolith__strata__board__inspect({board,capture:id,anchor:saved.anchor});
		if (point.version !== snapshot.version || point.rows[0].anchor.author.kind !== 'agent') throw Error('Mismatch on freeze');
		const correction = await tools.regolith__strata__board__poll({board,base:1,original:id});
		if (correction.id === id || !correction.snapshot.rows.some(r => r.kind === 'log' && r.log.id === 'late')) throw Error('Expected a correction');
		return {board,id:correction.id};
	`);
	const { board, id } = Schema.decodeSync(
		Schema.fromJsonString(Schema.Struct({ board: Schema.String, id: Schema.String })),
	)(result);
	await role(board, "viewer");
	const denied = await run(
		`try { await tools.regolith__strata__board__freeze({board:"${board}",id:"${id}",request:"second"}) } catch(error) { return String(error) }`,
	);
	assert.match(denied, /may read .* but not discuss/);
	await role(board, "none");
	const hidden = await run(
		`try { await tools.regolith__strata__board__poll({board:"${board}",base:1}) } catch(error) { return String(error) }`,
	);
	assert.match(hidden, /you can reach/);
});
