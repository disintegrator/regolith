// Raven's page on its way to the browser: the addresses the server gives, what each answers and how often. The browser's
// part of keeping the page is `roam.test.ts`'s. `raven` is the stand-in; the file `ui` in the folder is its version.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { rm, writeFile } from "node:fs/promises";
import { type IncomingMessage, request } from "node:http";
import { join } from "node:path";
import { after, afterEach, before, it } from "node:test";
import { brotliDecompressSync } from "node:zlib";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
	owner,
	type PagePerson,
	person,
	type TestServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { LOADER, type Part, pathOf } from "../frame.ts";
import { Pane, type Where } from "../own.ts";
import { reviewServer } from "./review-server.ts";
import { standInRaven } from "./stand-in/programs.ts";

const raven = await standInRaven();

let server: TestServer;
let where: Where;
before(async () => {
	({ server, where } = await reviewServer());
});
after(() => server.close(context));
afterEach(() => rm(join(where.folder, "ui"), { force: true }));

type Answer = { readonly status: number; readonly headers: Record<string, unknown>; readonly body: Buffer };

/** The answer as it is sent: `fetch` would undo its compression. */
const get = (url: string, headers: Record<string, string> = {}, method = "GET") =>
	new Promise<Answer>((resolve, reject) => {
		const asked = request(new URL(url, `http://127.0.0.1:${server.port}`), { headers, method }, (answer) => {
			const parts: Buffer[] = [];
			answer.on("data", (part: Buffer) => parts.push(part));
			answer.on("end", () =>
				resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body: Buffer.concat(parts) }),
			);
		});
		asked.on("error", reject).end();
	});

/** An address of `part` signed as the pane signs it, for a sign-in of `by`'s. */
const signed = (part: Part, by: PagePerson) =>
	server.host.root(async (ctx) => {
		const signIns = await ctx.get(SignIns, {});
		const { signIn } = await signIns.issue(
			{ person: by.person, name: by.name, provider: "test", subject: by.person, label: "Test", kind: "browser" },
			ctx,
		);
		return (await signIns.urlToken({ signIn, path: pathOf(part, where) }, ctx)).url;
	}, context);

/** What the pane answers the owner, asked as Pi's page asks. */
const framed = async (input: { readonly cache?: boolean }) => {
	const client = await server.client(await owner(server, context), context);
	return client.root(async (ctx) => (await ctx.get(Pane, where)).frame(input, ctx), context);
};
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

it("answers the page itself without `cache`, after Raven has said that it runs", async () => {
	for (const input of [{}, { cache: false }]) {
		const answer = await framed(input);
		assert.deepEqual(Object.keys(answer), ["url"]);
		assert.ok(answer.url.startsWith(`${pathOf("frame", where)}?`), answer.url);
	}
	const host = await raven.running("host");
	assert.ok(!host.told.some(({ method }) => method === "frame"), "the page is not made for nothing");
});

it("names the page Raven has now, by the bytes its address answers with", async () => {
	const by = await owner(server, context);
	const named = async () => {
		const answer = await framed({ cache: true });
		assert.ok(answer.url.startsWith(`${pathOf("load", where)}?`), answer.url);
		assert.ok(answer.asset?.startsWith(`${pathOf("asset", where)}?`), answer.asset);
		assert.match(answer.hash ?? "", /^[0-9a-f]{64}$/);
		return answer.hash;
	};
	const first = await named();
	assert.equal(await named(), first);
	assert.equal(sha256((await get(await signed("asset", by))).body), first);
	// The frame of old gets the very same page.
	assert.equal(sha256((await get(await signed("frame", by))).body), first);

	await writeFile(join(where.folder, "ui"), "zweite Fassung: größer");
	const second = await named();
	assert.notEqual(second, first);
	assert.equal(sha256((await get(await signed("asset", by))).body), second);
});

it("answers the page itself where Raven makes it anew for each load", async () => {
	for (const nonced of ["script-src 'nonce-3q2+7w=='", '<script type="module" nonce="3q2+7w==">']) {
		await writeFile(join(where.folder, "ui"), nonced);
		const answer = await framed({ cache: true });
		assert.deepEqual(Object.keys(answer), ["url"], nonced);
		assert.ok(answer.url.startsWith(`${pathOf("frame", where)}?`), answer.url);
	}
	// Raven's page of today only speaks of nonces, in its code.
	await writeFile(join(where.folder, "ui"), "for (const one of all('[nonce]')) one.removeAttribute('nonce')");
	assert.ok((await framed({ cache: true })).hash !== undefined);
});

it("sends the bytes compressed to a browser that takes Brotli, as nothing it would show", async () => {
	const by = await owner(server, context);
	const plain = await get(await signed("asset", by), { "accept-encoding": "gzip, br;q=0" });
	assert.equal(plain.headers["content-encoding"], undefined);
	const packed = await get(await signed("asset", by), { "accept-encoding": "gzip, deflate, br, zstd" });
	assert.equal(packed.headers["content-encoding"], "br");
	assert.equal(packed.headers["content-length"], String(packed.body.byteLength));
	assert.ok(packed.body.byteLength < plain.body.byteLength / 10);
	assert.ok(brotliDecompressSync(packed.body).equals(plain.body));
	for (const { headers } of [plain, packed]) {
		assert.equal(headers["content-type"], "text/plain; charset=utf-8");
		assert.match(String(headers["content-disposition"]), /^attachment/);
		assert.equal(headers["content-security-policy"], "default-src 'none'; sandbox");
		assert.equal(headers["cache-control"], "no-store");
		assert.equal(headers["vary"], "Accept-Encoding");
	}
});

it("gives the small page the very policy of Raven's, and nothing of the review", async () => {
	const by = await owner(server, context);
	const [page, loader] = [await get(await signed("frame", by)), await get(await signed("load", by))];
	assert.equal(loader.body.toString("utf8"), LOADER);
	for (const name of ["content-security-policy", "x-frame-options", "cache-control", "content-type"])
		assert.equal(loader.headers[name], page.headers[name], name);
	assert.match(String(loader.headers["content-security-policy"]), /sandbox allow-scripts allow-forms;/);
	assert.equal(loader.headers["cache-control"], "no-store");
});

it("answers a signed address once, and none for another", async () => {
	const by = await owner(server, context);
	for (const path of ["frame", "asset", "load"] as const) {
		const url = await signed(path, by);
		assert.equal((await get(url)).status, 200, path);
		assert.equal((await get(url)).status, 401, `${path}, again`);
		assert.equal((await get(pathOf(path, where))).status, 401, `${path}, unsigned`);
	}
	const { search } = new URL(await signed("load", by), "http://pi.test");
	assert.equal((await get(`${pathOf("asset", where)}${search}`)).status, 401);
});

it("asks for the person's rights when the address is used, not only when it is given", async () => {
	const things = await thingsStore(server.host, context);
	const eve = await person(server, { name: "Eve", in: [things.pi], role: "editor" }, context);
	const urls = await Promise.all((["frame", "asset", "load"] as const).map((path) => signed(path, eve)));
	assert.equal((await get(await signed("load", eve))).status, 200);
	const by = { kind: "person", person: (await owner(server, context)).person } as const;
	const party = { kind: "person", person: eve.person } as const;
	await things.setRole({ workspace: things.pi, party, role: "viewer", source: by, by }, context);
	for (const url of urls) assert.equal((await get(url)).status, 403);
});

/** More than the sockets between the server and a browser that doesn't read take in by themselves. */
const HUGE = 24 * 1024 * 1024;

/** Asks for a huge page and stops reading at its head: most of it is still the server's. */
async function halfway(url: string) {
	await writeFile(join(where.folder, "ui"), "x".repeat(HUGE));
	const asked = request(new URL(url, `http://127.0.0.1:${server.port}`));
	const answer = await new Promise<IncomingMessage>((resolve, reject) => {
		asked.on("response", resolve).on("error", reject).end();
	});
	assert.equal(answer.statusCode, 200);
	assert.ok(Number(answer.headers["content-length"]) > HUGE);
	return answer;
}

it("cuts the bytes off when the person loses the review while they are sent", async () => {
	const things = await thingsStore(server.host, context);
	const joe = await person(server, { name: "Joe", in: [things.pi], role: "editor" }, context);
	const answer = await halfway(await signed("asset", joe));
	const client = await server.client(joe, context);
	await client.root(async (ctx) => {
		const pane = await ctx.get(Pane, where);
		const by = { kind: "person", person: (await owner(server, context)).person } as const;
		const party = { kind: "person", person: joe.person } as const;
		await things.setRole({ workspace: things.pi, party, role: "viewer", source: by, by }, context);
		await until(pane.state, ({ kind }) => kind !== "live", within("the loss of the review", ctx));
	}, context);
	let got = 0;
	await assert.rejects(async () => {
		for await (const part of answer) got += (part as Buffer).byteLength;
	}, /aborted/);
	assert.ok(got < HUGE, `${got} bytes came`);
});

it("holds the review to the last byte, and lets go of it then, without a body, and when the browser goes", async () => {
	const by = await owner(server, context);
	const holds = server.host.references(Pane);
	const held = (count: number) => until(holds, ({ length }) => length === count, within(`${count} holds`, context));
	await held(0);

	const gone = await halfway(await signed("asset", by));
	assert.equal(holds.value.length, 1);
	gone.destroy();
	await held(0);

	const whole = await halfway(await signed("asset", by));
	assert.equal(holds.value.length, 1);
	whole.resume();
	await once(whole, "end");
	await held(0);

	const head = await get(await signed("asset", by), {}, "HEAD");
	assert.deepEqual([head.status, head.body.byteLength], [200, 0]);
	await held(0);
});
