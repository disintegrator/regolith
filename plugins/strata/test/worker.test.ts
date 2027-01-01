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
import { Mentions } from "@earendil-works/pi-roam/v1/mentions";
import { Expansion } from "@earendil-works/pi-roam/v1/worker/mentions";
import * as Schema from "effect/Schema";
import { pluginRepository } from "../../../shared/testing.ts";
import { type BoardId, BoardKind } from "../contract.ts";
import { discussProbe, evidenceMention } from "../mention.ts";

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

async function role(board: string, role: "participant" | "viewer" | "none") {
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

function expandMention({ type, subject, label }: ReturnType<typeof evidenceMention>) {
	return h.host.root(async (ctx) => {
		const text = `@${label}`;
		const expansion = await ctx.get(Expansion, {});
		const { mentions } = await expansion.expand(
			{
				conversation: "1" as ConversationKey,
				text,
				deadline: epochPlus(epochNow(), 2000),
				mentions: [{ at: 0, end: text.length, label, type, subject }],
			},
			ctx,
		);
		return mentions[0];
	}, context);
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
		expandMention(evidenceMention({ workspace: h.workspace, ...ref, board: ref.board as BoardId, thread }));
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

it("checks an invitation as its receiving agent at send time, binds the exact comment, and posts only one deliberate answer", async () => {
	const made = await run(`
 const {board}=await tools.regolith__strata__board__publish({name:'Restricted example'});
 return board;
 `);
	const board = made as BoardId;
	const workspace = h.workspace;
	const principal = await owner(server, context);
	const point = await server.host.root(
		async (ctx) => {
			const ref = await ctx.get(BoardKind.contract, { workspace, thing: board });
			const capture = ref.manifest!.value.latest!;
			const anchor = (await ref.review!({ capture }, ctx))!.anchors[1].id;
			const { id: thread } = await ref.comment!(
				{ capture, anchor, text: "Private first question", request: "first" },
				ctx,
			);
			const comment = (await ref.review!({ capture }, ctx))!.threads[0].comments[0].id;
			const { id: question } = await ref.ask!(
				{ session: h.session, capture, thread, comment, request: "invite" },
				ctx,
			);
			await ref.reply!({ capture, thread, text: "Later comment", request: "later" }, ctx);
			const { id: second } = await ref.ask!({ session: h.session, capture, thread, request: "follow-up" }, ctx);
			return { capture, anchor, thread, comment, question, second };
		},
		context,
		{ principal },
	);
	const chip = evidenceMention({ workspace, board, ...point });
	assert.equal(chip.label, "Strata question");
	assert.ok(!("second" in chip.subject));
	const expanded = await expandMention(chip);
	assert.equal(expanded.mention.outcome, "expanded");
	assert.match(JSON.stringify(expanded.content), new RegExp(point.question));
	assert.doesNotMatch(JSON.stringify(expanded.content), /Private|Later|Payment|retry/);
	const input = { board, capture: point.capture, thread: point.thread, question: point.question };
	const answer = await run(`
 const input=${JSON.stringify(input)};
 const prompt=await tools.regolith__strata__board__thread(input);
 if (prompt.rows.length!==1 || prompt.rows[0].text!=='Private first question' || prompt.answered) throw Error('Wrong invitation');
 const reply={...input,text:'Bounded answer',request:'answer',citations:[prompt.anchor]};
 const {id}=await tools.regolith__strata__board__reply(reply);
 const retry=await tools.regolith__strata__board__reply(reply);
 const after=await tools.regolith__strata__board__thread(input);
 if (!after.answered || retry.id!==id) throw Error('Not deduplicated');
 return 'one answer';
 `);
	assert.equal(answer, "one answer");
	assert.equal((await expandMention(chip)).mention.outcome, "unavailable");
	const followUp = evidenceMention({
		workspace,
		board,
		capture: point.capture,
		anchor: point.anchor,
		thread: point.thread,
		question: point.second,
	});
	const check = (...chips: (ReturnType<typeof evidenceMention> | ReturnType<typeof discussProbe>)[]) =>
		h.host.root(
			async (ctx) => {
				const checker = await ctx.get(Mentions, { session: h.session, conversation: "1" as ConversationKey });
				return checker.check!({ mentions: chips.map(({ type, subject }) => ({ type, subject })) }, ctx);
			},
			context,
			{ principal },
		);
	// The grant still exists, but the first question was answered. A retry with the same ID must not
	// wake the recipient with an unavailable chip, nor can a different comment or expired board pass.
	assert.deepEqual(
		await check(
			chip,
			followUp,
			evidenceMention({ ...followUp.subject, comment: point.comment }),
			evidenceMention({ ...followUp.subject, capture: "gone" }),
			evidenceMention({ ...followUp.subject, anchor: "wrong" }),
		),
		["unavailable", "readable", "unavailable", "unavailable", "unavailable"],
	);
	const resolve = (resolved: boolean) =>
		server.host.root(
			async (ctx) => {
				const ref = await ctx.get(BoardKind.contract, { workspace, thing: board });
				await ref.resolve!({ capture: point.capture, thread: point.thread, resolved }, ctx);
			},
			context,
			{ principal },
		);
	await resolve(true);
	assert.deepEqual(await check(followUp), ["unavailable"]);
	assert.equal((await expandMention(followUp)).mention.outcome, "unavailable");
	await resolve(false);
	const probe = discussProbe(followUp.subject, h.session);
	const ordinary = evidenceMention(probe.subject);
	assert.ok(!("probeFor" in ordinary.subject));
	assert.deepEqual(await check(followUp, probe, ordinary), ["readable", "readable", "readable"]);
	await role(board, "viewer");
	assert.deepEqual(await check(followUp, probe, ordinary), ["unavailable", "unavailable", "readable"]);
	await role(board, "none");
	assert.deepEqual(await check(followUp), ["unavailable"]);
	const refused = await expandMention(followUp);
	assert.equal(refused.mention.outcome, "unavailable");
	assert.doesNotMatch(JSON.stringify(refused.content), /Frozen Strata|Private|Later|Payment|retry/);
});

it("edits a single panel with CAS, preserving frozen evidence and rejecting invalid or unprivileged writes", async () => {
	const board = await run(`
  const {template}=await tools.regolith__strata__board__preflight({});
  const definition=template.definition;
  definition.groups=[{id:'section',title:'Overview',layout:'row'}];
  definition.transforms=[{id:'delta',label:'Change',operation:'difference',left:'current',right:'previous'}];
  definition.panels[0].group='section';
  const {board,capture}=await tools.regolith__strata__board__publish({name:'Revisioned',publication:{definition}});
  const {manifest:before}=await tools.regolith__strata__board__inspect({board});
  const base=before.revision;
  const panel=before.definition.panels[0];
  const changes=['left','right'].map(title=>({board,base,panel:{...panel,title,display:'points',series:['delta']}}));
  const responses=await Promise.all(changes.map(change=>tools.regolith__strata__board__replace_panel(change)));
  const win=responses.findIndex(r=>r.applied);
  const saved=responses[win];
  const stale=responses[1-win];
  if (!saved || stale.applied || saved.revision!==base+1 || saved.diff || !saved.warning.includes('Untrusted')) throw Error('Expected exactly one successful edit');
  const proposed={...before.definition,panels:[changes[win].panel,...before.definition.panels.slice(1)]};
  if (saved.definition.panels[0].title!==changes[win].panel.title || saved.definition.panels[0].display!=='points') throw Error('Missing replacement');
  const unchanged=({panels,...rest})=>JSON.stringify([rest,panels.slice(1)]);
  if (unchanged(saved.definition)!==unchanged(proposed)) throw Error('Panel edit changed other fields');
  if (!stale.warning.includes('Untrusted') || stale.revision!==saved.revision || stale.diff.more || stale.diff.keys.join()!=='panel/trend' || JSON.stringify(stale.definition)!==JSON.stringify(saved.definition)) throw Error('Missing conflict details');
  const losing={...before.definition,scope:{...before.definition.scope,region:'another'}};
  const whole=await tools.regolith__strata__board__revise({board,base,definition:losing});
  if (whole.applied || whole.diff.keys.join()!=='scope,panel/trend' || whole.revision!==saved.revision || !whole.warning.includes('Untrusted')) throw Error('Missing whole-definition diff');
  for(const invalid of [{...panel,id:'absent'},{...panel,group:'unknown'},{...panel,series:['not_a_series']}]) {
   let rejected=false;
   try {await tools.regolith__strata__board__replace_panel({board,base:saved.revision,panel:invalid});} catch {rejected=true;}
   if (!rejected) throw Error('Invalid edit accepted');
  }
  const {manifest:after}=await tools.regolith__strata__board__inspect({board});
  if (after.revision!==saved.revision || JSON.stringify(after.definition)!==JSON.stringify(saved.definition) || after.latest!==capture || JSON.stringify(after.captures)!==JSON.stringify(before.captures)) throw Error('Side effect on invalid or stale edit');
  const old=await tools.regolith__strata__board__inspect({board,capture});
  if (!old.rows.some(r=>r.kind==='definition'&&r.definition.panels[0].title===panel.title))throw Error('Frozen definition replaced');
  return board;
 `);
	await role(board, "participant");
	const denied = await run(`
  const board='${board}';
  const {manifest}=await tools.regolith__strata__board__inspect({board});
  try { await tools.regolith__strata__board__replace_panel({board,base:manifest.revision,panel:manifest.definition.panels[0]}); }
  catch(error){return String(error);}
 `);
	assert.match(denied, /may read .* but not edit/);
});

it("appends supplied evidence once without changing old anchors, accepting bound boards or escalating permissions", async () => {
	const board = await run(`
  const {template}=await tools.regolith__strata__board__preflight({});
  const {binding,...definition}=template.definition;
  const coverage=definition.scope.window;
  const frames=version=>({version,coverage,truncated:false,series:[],spans:[],events:[],logs:[{
   id:version,at:coverage.from,service:'example',severity:'info',message:'synthetic '+version
  }]});
  const marks=id=>[{focus:{selection:{rows:[id]}}}];
  const original=await tools.regolith__strata__board__publish({name:'Snapshots',publication:{definition,frames:frames('old'),marks:marks('old')}});
  const {board}=original;
  const {manifest}=await tools.regolith__strata__board__inspect({board});
  const first=await tools.regolith__strata__board__inspect(original);
  const anchor=first.rows[0].anchors[0];
  const input={board,base:manifest.revision,supplyGeneration:manifest.supplyGeneration,frames:frames('new'),marks:marks('new'),request:'approved1'};
  const reject=async change=>{
   try {await tools.regolith__strata__board__supply({...input,...change});} catch {return;}
   throw Error('Expected supply refusal');
  };
  const bound=await tools.regolith__strata__board__publish({name:'Template',template:template.definition});
  await reject({board:bound.board});
  if ((await tools.regolith__strata__board__inspect({board:bound.board})).manifest.latest) throw Error('Wrote to a bound board');
  await reject({marks:marks('absent')});
  await reject({frames:{...frames('bad'),coverage:{from:coverage.from,to:coverage.to+1}}});
  const {id}=await tools.regolith__strata__board__supply(input);
  if (!id || id===original.capture) throw Error('Not a new capture');
  const latest=await tools.regolith__strata__board__inspect({board,capture:id});
  const mark=await tools.regolith__strata__board__inspect({board,capture:id,anchor:latest.rows[0].anchors[0]});
  if(mark.rows[0].anchor.author.kind!=='agent'||!mark.rows.some(r=>r.kind==='log'&&r.log.id==='new'))throw Error('Missing supplied mark');
  const old=await tools.regolith__strata__board__inspect({...original,anchor});
  if(!old.rows.some(r=>r.kind==='log'&&r.log.id==='old'))throw Error('Old evidence replaced');
  const edit=await tools.regolith__strata__board__revise({board,base:input.base,definition});
  if(!edit.applied)throw Error('Supply changed revision');
  const retry=await tools.regolith__strata__board__supply(input);
  if(retry.id!==id)throw Error('Identical retry did not return the same receipt');
  await reject({request:'stale'});
  await reject({base:edit.revision});
  const {manifest:after}=await tools.regolith__strata__board__inspect({board});
  if(after.latest!==id||after.captures.length!==2||after.supplyGeneration!==manifest.supplyGeneration+1)throw Error('Unexpected extra capture');
  return board;
 `);
	await role(board, "participant");
	const denied = await run(`
  const board='${board}';
  const {manifest}=await tools.regolith__strata__board__inspect({board});
  const frames={coverage:manifest.definition.scope.window,version:'deny',truncated:false,logs:[],series:[],spans:[],events:[]};
  try {await tools.regolith__strata__board__supply({board,base:manifest.revision,supplyGeneration:manifest.supplyGeneration,frames,request:'new'});} catch(error){return String(error);}
 `);
	assert.match(denied, /may read .* but not edit/);
});
