// Raven's page out of the browser's own store and from the server, with both in memory.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { type Browser, pageOf } from "../page-cache.ts";

const PAGE = "\uFEFF<!doctype html><title>größer</title>\n";
const hashOf = (page: string) => createHash("sha256").update(page).digest("hex");
const ASSET = "/x/frame?token=secret";
const signal = new AbortController().signal;

function browser(served: () => Response = () => new Response(PAGE)) {
	const kept = new Map<string, Response>();
	const asked: RequestInit[] = [];
	const urlOf = (key: RequestInfo | URL) => (key instanceof Request ? key.url : String(key));
	const store: Awaited<ReturnType<Browser["open"]>> = {
		match: async (key) => kept.get(urlOf(key))?.clone(),
		put: async (key, answer) => void kept.set(urlOf(key), answer),
		delete: async (key) => kept.delete(urlOf(key)),
		keys: async () => [...kept.keys()].map((url) => new Request(url)),
	};
	const parts: Browser = {
		open: async () => store,
		fetch: async (address, init) => {
			assert.equal(address, ASSET);
			asked.push(init);
			return served();
		},
	};
	return { kept, asked, store, parts };
}

/** Until what is kept beside the answer is kept. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

it("asks for a page once, exactly as it is, and finds it again by its digest", async () => {
	const { kept, asked, parts } = browser();
	const source = { hash: hashOf(PAGE), asset: ASSET };
	assert.equal(await pageOf(source, signal, parts), PAGE);
	await settled();
	assert.equal(await pageOf(source, signal, parts), PAGE);
	assert.equal(asked.length, 1);
	assert.equal(asked[0]?.redirect, "error");
	assert.equal(asked[0]?.mode, "same-origin");
	assert.equal(asked[0]?.cache, "no-store");
	const [[key, answer]] = [...kept] as [[string, Response]];
	assert.equal(key, `https://raven.invalid/${source.hash}`);
	assert.deepEqual([...answer.headers], [["content-type", "application/octet-stream"]]);
});

it("puts a new page in the place of one that was changed where it lay", async () => {
	const { kept, asked, parts } = browser();
	const hash = hashOf(PAGE);
	const key = `https://raven.invalid/${hash}`;
	kept.set(key, new Response("<script>evil()</script>"));
	assert.equal(await pageOf({ hash, asset: ASSET }, signal, parts), PAGE);
	await settled();
	assert.equal(asked.length, 1);
	assert.equal(await kept.get(key)?.clone().text(), PAGE.slice(1), "`text` drops the mark");
});

it("takes and keeps no page with another digest, and no answer that isn't one", async () => {
	const other = browser(() => new Response("another"));
	await assert.rejects(pageOf({ hash: hashOf(PAGE), asset: ASSET }, signal, other.parts), /another digest/);
	const refused = browser(() => new Response(PAGE, { status: 403 }));
	await assert.rejects(pageOf({ hash: hashOf(PAGE), asset: ASSET }, signal, refused.parts), (error: Error) => {
		assert.match(error.message, /403/);
		assert.doesNotMatch(error.message, /secret/);
		return true;
	});
	await assert.rejects(pageOf({ hash: "../x", asset: ASSET }, signal, other.parts), /without a digest/);
	await settled();
	assert.equal(other.kept.size + refused.kept.size, 0);
});

it("keeps the last three versions", async () => {
	const { kept, store } = browser();
	const versions = ["1", "2", "3", "4", "5"];
	for (const version of versions) {
		const parts: Browser = { open: async () => store, fetch: async () => new Response(version) };
		await pageOf({ hash: hashOf(version), asset: ASSET }, signal, parts);
		await settled();
	}
	assert.deepEqual(
		[...kept.keys()],
		versions.slice(2).map((version) => `https://raven.invalid/${hashOf(version)}`),
	);
});

it("does without a store the browser refuses, or one that is full", async () => {
	const { parts, store } = browser();
	const source = { hash: hashOf(PAGE), asset: ASSET };
	const denied = () => Promise.reject(new Error("denied"));
	assert.equal(await pageOf(source, signal, { ...parts, open: denied }), PAGE);
	const forbidden = () => {
		throw new Error("The operation is insecure.");
	};
	assert.equal(await pageOf(source, signal, { ...parts, open: forbidden }), PAGE);
	const full = { ...store, match: denied, put: denied, keys: denied };
	assert.equal(await pageOf(source, signal, { ...parts, open: async () => full }), PAGE);
	await settled();
});

it("keeps three also when others kept theirs meanwhile", async () => {
	const { kept, store, parts } = browser();
	for (const version of ["1", "2", "3", "4", "5"])
		kept.set(`https://raven.invalid/${hashOf(version)}`, new Response(version));
	const hash = hashOf(PAGE);
	const others = store.put;
	const busy: typeof store = {
		...store,
		put: async (...entry) => {
			await others(...entry);
			await others(`https://raven.invalid/${hashOf("6")}`, new Response("6"));
		},
	};
	await pageOf({ hash, asset: ASSET }, signal, { ...parts, open: async () => busy });
	await settled();
	assert.deepEqual(
		[...kept.keys()],
		[hashOf("5"), hash, hashOf("6")].map((each) => `https://raven.invalid/${each}`),
	);
});

it("neither gives nor keeps a page that nobody waits for any more", async () => {
	const gone = new AbortController();
	const { kept, parts } = browser(() => {
		gone.abort();
		return new Response(PAGE);
	});
	await assert.rejects(pageOf({ hash: hashOf(PAGE), asset: ASSET }, gone.signal, parts), /abort/i);
	await settled();
	assert.equal(kept.size, 0);
});

it("asks for nothing once nobody waits", async () => {
	const { asked, parts } = browser();
	await assert.rejects(pageOf({ hash: hashOf(PAGE), asset: ASSET }, AbortSignal.abort(), parts), /abort/i);
	assert.equal(asked.length, 0);
});
