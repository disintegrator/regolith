// What a person's comments go through on their way to the agent, with Raven and the conversation in memory.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import { fromRoam, refusal, type RoamError, runRoam } from "../../../shared/roam.ts";
import type { Proposal } from "../own.ts";
import { Conversation, type Drafts, prepare, Raven, send } from "../sending.ts";

const COMMENTS: Proposal = { decision: "commented", changeSetId: "c1" };
const RECEIPT = { delivered: true, closed: false, sent: 1 };

function world() {
	const drafts: Drafts = new Map();
	const now: { ticket: string; text: unknown; ackFails: boolean; sayFails: boolean; sayWaits?: () => void } = {
		ticket: "t1",
		text: "Rename this.",
		ackFails: false,
		sayFails: false,
	};
	const log: string[] = [];
	const said = new Map<string, string>();
	const raven = Raven.of({
		call: (method) =>
			Effect.suspend((): Effect.Effect<unknown, RoamError> => {
				log.push(method);
				if (method === "prepare") return Effect.succeed({ ticket: now.ticket, text: now.text });
				return now.ackFails ? Effect.fail(refusal("gone")) : Effect.succeed(RECEIPT);
			}),
	});
	const conversation = Conversation.of({
		say: ({ text, requestId }) =>
			Effect.suspend((): Effect.Effect<void, RoamError> => {
				log.push("say");
				if (now.sayWaits !== undefined) {
					const waits = now.sayWaits;
					return fromRoam(
						(ctx) =>
							new Promise<void>((_, stopped) => {
								ctx.abortSignal?.addEventListener("abort", () => stopped(ctx.abortSignal?.reason));
								waits();
							}),
					);
				}
				if (now.sayFails) return Effect.fail(refusal("archived"));
				said.set(requestId, text);
				return Effect.void;
			}),
	});
	const run = <A>(effect: Effect.Effect<A, RoamError, Raven | Conversation>, ctx: Context = BACKGROUND_CONTEXT) =>
		runRoam(effect.pipe(Effect.provideService(Raven, raven), Effect.provideService(Conversation, conversation)), ctx);
	return {
		now,
		log,
		said,
		drafts,
		prepare: () => run(prepare(drafts, COMMENTS)),
		send: (draft: string, ctx?: Context) => run(send(drafts, draft), ctx),
	};
}

it("shows what would be sent and sends nothing", async () => {
	const w = world();
	assert.equal((await w.prepare()).text, "Rename this.");
	assert.deepEqual(w.log, ["prepare"]);
});

it("marks the comments as sent only after the conversation has them", async () => {
	const w = world();
	const { draft } = await w.prepare();
	assert.deepEqual(await w.send(draft), RECEIPT);
	assert.deepEqual(w.log, ["prepare", "prepare", "say", "ack"]);
	assert.deepEqual([...w.said.values()], ["Rename this."]);
	assert.equal(w.drafts.size, 0);
});

it("marks nothing when the conversation didn't take them", async () => {
	const w = world();
	const { draft } = await w.prepare();
	w.now.sayFails = true;
	await assert.rejects(w.send(draft), /archived/);
	assert.ok(!w.log.includes("ack"));
});

it("sends nothing but what was shown", async () => {
	const w = world();
	const { draft } = await w.prepare();
	w.now.text = "Delete everything.";
	await assert.rejects(w.send(draft), /not what would be sent/);
	await assert.rejects(w.send("never-shown"), /not what would be sent/);
	assert.equal(w.said.size, 0);
});

it("sends what was shown under a name, whatever Raven puts under the same ticket later", async () => {
	const w = world();
	const first = await w.prepare();
	w.now.text = "Delete everything.";
	const second = await w.prepare();
	assert.notEqual(second.draft, first.draft);
	await assert.rejects(w.send(first.draft), /not what would be sent/);
	assert.equal(w.said.size, 0);
	await w.send(second.draft);
	w.now.text = "Rename this.";
	await w.send((await w.prepare()).draft);
	assert.deepEqual([...w.said.values()], ["Delete everything.", "Rename this."], "neither passes for the other");
});

it("says it once, however often it is shown and sent", async () => {
	const w = world();
	const { draft } = await w.prepare();
	w.now.ackFails = true;
	await assert.rejects(w.send(draft), /not marked as sent/);
	w.now.ackFails = false;
	assert.deepEqual(await w.send((await w.prepare()).draft), RECEIPT);
	assert.equal(w.said.size, 1, "the conversation knows it by the same name");
});

it("marks them in a Raven that started anew, which has to be asked for the ticket first", async () => {
	const w = world();
	const { draft } = await w.prepare();
	w.now.ackFails = true;
	await assert.rejects(w.send(draft), /not marked as sent/);
	w.now.ackFails = false;
	w.log.length = 0;
	assert.deepEqual(await w.send(draft), RECEIPT);
	assert.deepEqual(w.log, ["prepare", "ack"]);
});

it("goes on to mark them when the page goes away as they are sent", async () => {
	const w = world();
	const { draft } = await w.prepare();
	const page = new AbortController();
	const has = w.said.set.bind(w.said);
	w.said.set = (...entry) => {
		page.abort();
		return has(...entry);
	};
	await w.send(draft, withAbortSignal(page.signal, BACKGROUND_CONTEXT)).catch(() => undefined);
	assert.equal(w.log.at(-1), "ack");
});

it("sends nothing for someone who loses the right to while the conversation isn't ready", async () => {
	const w = world();
	const { draft } = await w.prepare();
	const held = new AbortController();
	w.now.sayWaits = () => held.abort(new Error("revoked"));
	await assert.rejects(w.send(draft, withAbortSignal(held.signal, BACKGROUND_CONTEXT)), /revoked/);
	assert.equal(w.said.size, 0);
	assert.equal(w.log.at(-1), "say", "nothing is marked as sent");
	assert.equal(w.drafts.get(draft)?.sent, false);
});

it("refuses an answer it doesn't understand, and an empty message", async () => {
	const w = world();
	w.now.text = 7;
	await assert.rejects(w.prepare(), /another shape/);
	w.now.text = "";
	await assert.rejects(w.prepare(), /another shape/);
});
