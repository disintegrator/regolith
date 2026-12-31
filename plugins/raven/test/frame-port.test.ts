// What the page passes on of what Raven's page asks for over its port, and what it keeps from it.
import assert from "node:assert/strict";
import { once } from "node:events";
import { after, it } from "node:test";
import { type Answer, answerOn, asksForPage } from "../frame-port.ts";
import type { Look } from "../look.ts";

const open: MessagePort[] = [];
after(() => {
	for (const port of open) port.close();
});

function talk(answers: Answer) {
	const { port1, port2 } = new MessageChannel();
	open.push(port1, port2);
	const link = answerOn(port1, (why) => why, answers);
	port2.start();
	const say = async (message: unknown) => {
		const heard = once(port2, "message");
		port2.postMessage(message);
		const [answer] = (await heard) as [unknown];
		return answer;
	};
	return Object.assign(say, { link, port: port2, only: (message: unknown) => port2.postMessage(message) });
}

it("answers each ask by its number, and a refusal in its words", async () => {
	const say = talk(async (method, input) => {
		if (method === "open") throw new Error("No repository here.");
		return { method, input };
	});
	assert.deepEqual(await say({ id: 1, method: "rpc", input: { a: 1 } }), {
		id: 1,
		result: { method: "rpc", input: { a: 1 } },
	});
	assert.deepEqual(await say({ id: 2, method: "open" }), { id: 2, error: "No repository here." });
});

it("passes on nothing but the asks a review has", async () => {
	const asked: string[] = [];
	const say = talk(async (method) => {
		asked.push(method);
	});
	for (const method of ["ack", "reply", "reply_to_comments", "share", "frame", "toString"])
		assert.deepEqual(await say({ id: 3, method, input: {} }), { id: 3, error: "unknownAsk" });
	assert.deepEqual(asked, []);
});

it("refuses what is too big or no JSON, and more than it can keep up with", async () => {
	const say = talk(() => new Promise(() => undefined));
	assert.deepEqual(await say({ id: 4, method: "rpc", input: "x".repeat(600_000) }), { id: 4, error: "tooBig" });
	const loop: { self?: unknown } = {};
	loop.self = loop;
	assert.deepEqual(await say({ id: 5, method: "rpc", input: loop }), { id: 5, error: "tooBig" });
	for (let id = 6; id < 69; id++) say.only({ id, method: "rpc" });
	say.only({ id: 69, method: "rpc" });
	assert.deepEqual(await say({ id: 70, method: "rpc" }), { id: 70, error: "tooMany" });
});

it("tells the page Pi's look and hands it a font, unasked and without a number", async () => {
	const { link, port } = talk(async () => undefined);
	const next = async () => ((await once(port, "message")) as [unknown])[0];
	const look = { dark: true, uiFontSize: 16 } as Look;
	const dressed = next();
	link.dress(look);
	assert.deepEqual(await dressed, { kind: "raven.theme", theme: look });
	const bytes = new Uint8Array([1, 2, 3]).buffer;
	const lent = next();
	link.lend({ family: "Niphra Sans", weight: "200 800", bytes });
	const font = (await lent) as { bytes: ArrayBuffer };
	assert.deepEqual(
		{ ...font, bytes: [...new Uint8Array(font.bytes)] },
		{
			kind: "raven.font",
			family: "Niphra Sans",
			weight: "200 800",
			bytes: [1, 2, 3],
		},
	);
	assert.equal(bytes.byteLength, 0, "handed over, not copied");
});

it("gives a page only to the frame it is for, on the one port it brought", () => {
	const window = {} as Window;
	const frame = { contentWindow: window } as HTMLIFrameElement;
	const { port1, port2 } = new MessageChannel();
	open.push(port1, port2);
	const asks = { source: window, origin: "null", data: { kind: "raven.load", version: 1 }, ports: [port1] };
	const portOf = (event: object) => asksForPage({ ...asks, ...event } as unknown as MessageEvent, frame);
	assert.equal(portOf({}), port1);
	assert.equal(portOf({ source: {} }), undefined);
	assert.equal(portOf({ source: null }), undefined);
	assert.equal(portOf({ origin: "https://pi.example" }), undefined);
	assert.equal(portOf({ data: { kind: "raven.ready", version: 1 } }), undefined);
	assert.equal(portOf({ data: { kind: "raven.load", version: 2 } }), undefined);
	assert.equal(portOf({ ports: [] }), undefined);
	assert.equal(portOf({ ports: [port1, port2] }), undefined);
});
