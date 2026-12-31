// Raven's page as this browser keeps it. The page is large and the same for every review until Raven is updated, so its
// bytes are kept by their digest, which the server says at each load. They are never run here and never trusted for
// lying here: only bytes that have the digest go on, into the sandboxed frame.
import { ravenPlugin } from "./plugin.ts";

/** Where the page comes from: the digest it has now, and an address that gives it once. */
export type PageSource = { readonly hash: string; readonly asset: string };

/** What of the browser is used. */
export type Browser = {
	readonly open: () => Promise<Pick<Cache, "match" | "put" | "delete" | "keys">>;
	readonly fetch: (address: string, init: RequestInit) => Promise<Response>;
};

const HASH = /^[0-9a-f]{64}$/;
/** Of the last versions: the machines of one Pi may each have another. */
const KEPT = 3;

const BROWSER: Browser = {
	open: () => caches.open(ravenPlugin.id("pages")),
	fetch: (address, init) => fetch(address, init),
};

/** Whether this browser can check and keep a page. Without either it takes the page straight into the frame. */
export const keepsPages = (): boolean => isSecureContext && "caches" in globalThis && "subtle" in crypto;

/** The page of `source`: the kept one, else a new one, kept from then on. Rejects when neither has the digest. */
export async function pageOf(
	{ hash, asset }: PageSource,
	signal: AbortSignal,
	{ open, fetch: ask }: Browser = BROWSER,
): Promise<string> {
	if (!HASH.test(hash)) throw new Error("raven: a page without a digest");
	// No address of anybody's: nothing the page of Pi asks for is ever answered from here.
	const key = `https://raven.invalid/${hash}`;
	const store = await tried(open);
	const kept = await tried(async () => (await store?.match(key))?.arrayBuffer());
	signal.throwIfAborted();
	if (kept !== undefined) {
		const right = (await digestOf(kept)) === hash;
		signal.throwIfAborted();
		if (right) return textOf(kept);
		await tried(async () => store?.delete(key));
	}
	const answer = await ask(asset, {
		cache: "no-store",
		credentials: "same-origin",
		mode: "same-origin",
		redirect: "error",
		referrerPolicy: "no-referrer",
		signal,
	});
	if (!answer.ok) throw new Error(`raven: the page's address answered ${answer.status}`);
	const bytes = await answer.arrayBuffer();
	if ((await digestOf(bytes)) !== hash) throw new Error("raven: the page has another digest than it should");
	signal.throwIfAborted();
	if (store !== undefined) void tried(() => keep(store, key, bytes));
	return textOf(bytes);
}

/** Keeping the page is a help, no need: a browser may refuse to, even by throwing at the mere mention, or be full. */
async function tried<T>(run: () => Promise<T>): Promise<T | undefined> {
	try {
		return await run();
	} catch {
		return undefined;
	}
}

async function keep(store: Awaited<ReturnType<Browser["open"]>>, key: string, bytes: ArrayBuffer): Promise<void> {
	await store.put(key, new Response(bytes, { headers: { "Content-Type": "application/octet-stream" } }));
	// Counted after, with what other pages of Pi's kept meanwhile. The first ones kept come first.
	const others = (await store.keys()).filter(({ url }) => url !== key);
	await Promise.all(others.slice(0, Math.max(0, others.length - KEPT + 1)).map((each) => store.delete(each)));
}

async function digestOf(bytes: ArrayBuffer): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
	return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const textOf = (bytes: ArrayBuffer): string => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
