// Raven in the whole app: the pane from "+", the review in its frame, feedback on its way to the conversation, an agent
// opening the pane, and what is left of the program once the pane closes or the session's worker is killed. It needs the
// session's own pane grid and a worker process to kill. `raven` is a stand-in (`stand-in/`), so no Raven is needed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	DESKTOP,
	ids,
	type OpenedPage,
	openPage,
	owner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { ended, type Program, standInRaven, type Told } from "./stand-in/programs.ts";

const REPOSITORY = await pluginRepository("raven");
/** The program stays a moment after its last pane: a short one here. */
await writeFile(join(REPOSITORY, "plugins/raven/pace.ts"), "export const GRACE_MS = 200;\n");
const raven = await standInRaven();
const folder = await realpath(await mkdtemp(join(tmpdir(), "raven-review-")));
after(() => rm(folder, { recursive: true, force: true }));

const FEEDBACK = "Rename the flag in a.ts, please.";
const PANE = "[data-raven-pane]";
const FRAME = "[data-raven-frame]";
const CONFIRM = '[data-raven-confirm="send"]';
const GO = `${CONFIRM} [data-things-confirm-go]`;
const CANCEL = `${CONFIRM} [data-things-confirm-cancel]`;
const TRUST = '[data-raven-confirm="trust"]';
const is = (selector: string) => `document.querySelector(${JSON.stringify(selector)}) !== null`;
const isNot = (selector: string) => `document.querySelector(${JSON.stringify(selector)}) === null`;
const says = (text: string) => `document.body.innerText.includes(${JSON.stringify(text)})`;

/** One server and one page for all cases, each with a session of its own; a case that failed leaves neither to the next. */
let page: OpenedPage | undefined;
const close = async () => {
	const closing = page;
	page = undefined;
	await closing?.close(context);
};
after(close);
afterEach(async (test) => {
	if ("passed" in test && !test.passed) return close();
	// The case's pane goes with its document, and its programs with the pane.
	assert.deepEqual(await page?.browser.leave(), []);
	await raven.none();
});

/** A session at the folder whose model answers with `script`, shown in the app. */
async function opened(script: readonly string[]) {
	page ??= await openPage({ plugins: [REPOSITORY, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, context);
	const { server, as, browser } = page;
	const things = await thingsStore(server.host, context);
	const { pi } = things;
	const device = (await things.placesIn(pi, context)).find(({ kind }) => kind === ThisDevice.name);
	assert.ok(device !== undefined);
	const provider = await testModelProvider(server, { workspace: pi, by: as, script }, context);
	const workspace = await things.makeWorkspace(
		{
			kind: SessionWorkspace.name,
			workspace: pi,
			name: "Work",
			input: {
				model: { provider, model: ids.model("faux-1"), thinking: "off" },
				location: { kind: "folder", location: { machine: device.thing, folder } },
			},
			by: { kind: "person", person: as.person },
		},
		context,
	);
	await page.open(`/w/${pi}/${workspace}?app=pi.coding.app`);
	/** The session's worker process. */
	const worker = async (): Promise<number> => {
		const state = (await server.workers(context))[sessionOf(workspace)];
		assert.ok(state?.status === "running", `the worker is ${state?.status}`);
		return state.pid;
	};
	return { browser, server, worker };
}

/** Takes the picture `name` for a person, if `PICTURES` names a folder. */
async function picture(browser: Browser, name: string): Promise<void> {
	const { PICTURES } = process.env;
	if (PICTURES !== undefined) await browser.screenshot(`${PICTURES}/${name}.png`);
}

type Browser = OpenedPage["browser"];

/** Opens the pane as a person does, from the "+" after a pane's tabs. */
async function add(browser: Browser) {
	await browser.click("[data-coding-add]");
	await browser.settled("[data-coding-add-menu]");
	await browser.click('[data-coding-add-item="regolith.raven.pane"]');
}

/** Presses the stand-in page's strip at the bottom, which asks to trust the repository; the rest of it sends feedback. */
async function pressTrust(browser: Browser) {
	const { x, y, width, height } = await browser.box(FRAME);
	const at = { x: x + width / 2, y: y + height - 20, button: "left", clickCount: 1 };
	for (const type of ["mousePressed", "mouseReleased"])
		await browser.call("Input.dispatchMouseEvent", { type, ...at });
}

/**
 * Presses the button with the keyboard. It has just pushed the frame down, and the browser may still give the frame, a
 * process of its own, a click where the frame was before.
 */
async function pressKey(browser: Browser, button: string) {
	await browser.evaluate(`document.querySelector(${JSON.stringify(button)}).focus()`);
	const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" };
	for (const type of ["keyDown", "keyUp"]) await browser.call("Input.dispatchKeyEvent", { type, ...enter });
}

/** Presses `key` with Ctrl, outside the frame. */
async function pressCtrl(browser: Browser, key: { key: string; code: string; windowsVirtualKeyCode: number }) {
	for (const type of ["rawKeyDown", "keyUp"])
		await browser.call("Input.dispatchKeyEvent", { type, ...key, modifiers: 2 });
}

/** Picks the person's own theme from Pi's commands. */
async function pickTheme(browser: Browser, theme: "System" | "Light" | "Dark") {
	const field = "[data-command-menu] input";
	await pressCtrl(browser, { key: "k", code: "KeyK", windowsVirtualKeyCode: 75 });
	await browser.settled(field);
	await browser.type(field, "Theme");
	await browser.click('[data-command-row="Theme"]');
	await browser.click(`[data-command-row="${theme}"]`);
	await browser.wait(isNot("[data-command-menu]"));
}

/** The programs behind a pane whose frame shows the review. */
async function shown() {
	const host = await raven.running("host");
	const server = await raven.running("server");
	const inFrame = await host.tells("the shown review", ({ input }) => inputOf(input)["title"] !== undefined);
	return { host, server, inFrame: inputOf(inFrame["input"]) };
}

/** What the stand-in's page told through `rpc`. */
const inputOf = (input: unknown) =>
	((input as { input?: Record<string, unknown> } | undefined)?.input ?? {}) as Record<string, unknown>;

/** What each page that started in the frame told of itself, in order. */
const shows = (host: Program) =>
	host.told.map(({ input }) => inputOf(input)).filter(({ title }) => title !== undefined);

it("shows the review from +, sends its feedback once the person agrees, and ends the program with the pane", async () => {
	const { browser, server } = await opened(["On it."]);
	await add(browser);
	const { host, server: language, inFrame } = await shown();
	assert.deepEqual(host.told[0]?.["argv"], ["host"]);
	assert.equal(host.told[0]?.["cwd"], folder);
	assert.deepEqual(inFrame, { title: "A stand-in review", ui: "first", review: "first", isolated: true, wasm: true });

	const acknowledged = () => host.told.filter(({ method }) => method === "ack").length;
	await browser.click(FRAME);
	await browser.settled(CONFIRM);
	assert.equal(await browser.text("[data-raven-preview]"), FEEDBACK, "the person sees what is sent");
	await browser.click(CANCEL);
	await host.tells("the frame's refusal", ({ input }) => inputOf(input)["refused"] === true);
	await browser.wait(isNot(CONFIRM));
	assert.equal(acknowledged(), 0, "nothing sent is acknowledged");
	assert.equal(await browser.evaluate(says(FEEDBACK)), false, "nothing reached the conversation");

	await browser.click(FRAME);
	await browser.settled(CONFIRM);
	await browser.click(GO);
	const { input } = await host.tells("the frame's answer", (told) => inputOf(told["input"])["answer"] !== undefined);
	assert.equal((inputOf(input)["answer"] as { delivered?: boolean }).delivered, true);
	await browser.wait(`${isNot(CONFIRM)} && ${says(FEEDBACK)} && ${says("On it.")}`);
	assert.equal(acknowledged(), 1);

	await browser.click('[data-pane-close*="regolith.raven.pane"]');
	await browser.wait(isNot(PANE));
	await Promise.all([host.gone("the host"), language.gone("its language server")]);
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(server.errors, []);
});

it("opens beside the conversation when its agent asks, on the program the agent uses", async () => {
	const code = `
		await tools.regolith__raven__tools__open_review({});
		return await tools.regolith__raven__tools__describe_review({});`;
	const { browser, server } = await opened([callAnswer("codemode", { code }), "Have a look."]);
	await browser.type('[data-composer-field] [contenteditable="true"]', "Show me the review");
	await browser.click("[data-composer-send]");
	await browser.wait(is(FRAME));
	const { host } = await shown();
	await host.tells("the agent's question", ({ method }) => method === "describe");
	await browser.wait(says("Have a look."));
	assert.equal(raven.alive(), 2, "one host and its language server");
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(server.errors, []);
});

it("tells the person that the agent has a newer review, and loads it only when they say so", async () => {
	const open = callAnswer("codemode", { code: "return await tools.regolith__raven__tools__open_review({});" });
	const { browser, server } = await opened([
		open,
		"Have a look.",
		open,
		"Still the same.",
		open,
		"Look again.",
		open,
		"Done as you said.",
	]);
	const revision = join(folder, "revision");
	after(() => rm(revision, { force: true }));
	const ask = async (text: string, answer: string) => {
		await browser.type('[data-composer-field] [contenteditable="true"]', text);
		await browser.click("[data-composer-send]");
		await browser.wait(says(answer));
	};
	const older = "[data-raven-older]";
	await ask("Show me", "Have a look.");
	await browser.wait(is(FRAME));
	const { host } = await shown();
	const loads = () => shows(host).length;
	const loaded = (count: number) => host.tells(`load ${count}`, () => loads() === count);
	await ask("Anything new?", "Still the same.");
	assert.ok(await browser.evaluate(isNot(older)), "the same change is no newer one");

	await writeFile(revision, "second");
	await ask("Change it", "Look again.");
	await browser.wait(is(older));
	assert.equal(loads(), 1, "the page the person works in stays");
	await picture(browser, "raven-older");
	await pressKey(browser, "[data-raven-newer]");
	await loaded(2);
	await browser.wait(isNot(older));

	// Changed since the agent said so: what the person loads now is newer than that.
	await writeFile(revision, "third");
	await browser.click("[data-raven-reload]");
	await loaded(3);
	assert.ok(await browser.evaluate(isNot(older)), "nothing is newer than what was just loaded");

	// While the person is in the review itself: their feedback is what the agent answers with a new one.
	await browser.click('[data-pane-tab*="regolith.raven.pane"]');
	await browser.wait('location.pathname.includes("~side/regolith.raven.pane")');
	await writeFile(revision, "fourth");
	await browser.click(FRAME);
	await browser.settled(CONFIRM);
	await browser.click(GO);
	await browser.wait(says("Done as you said."));
	await browser.wait(is(older));
	assert.equal(loads(), 3);
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(server.errors, []);
	await rm(revision);
});

it("gives the open review Pi's look, and each change of it, without loading it anew", async () => {
	const { browser, server } = await opened([]);
	await browser.colorScheme("light");
	await add(browser);
	const { host } = await shown();
	type Look = { readonly page: number; readonly theme: Record<string, unknown> };
	const looks = () => host.told.map(({ input }) => inputOf(input)).filter((each) => "theme" in each) as Look[];
	/** The look the frame was told last, once it is `right`. */
	const look = async (what: string, right: (theme: Look["theme"]) => boolean): Promise<Look["theme"]> => {
		await host.tells(what, () => right(looks().at(-1)?.theme ?? {}));
		return looks().at(-1)!.theme;
	};
	const first = await look("the look at the start", ({ dark }) => dark === false);
	assert.equal(first["uiFontSize"], 16);

	await browser.colorScheme("dark");
	const night = await look("the device's dark", ({ dark }) => dark === true);
	assert.notEqual(night["surface0"], first["surface0"]);
	assert.notEqual(night["foreground"], first["foreground"]);

	// The person's own choice, against the device's.
	await pickTheme(browser, "Light");
	assert.deepEqual(await look("the person's light", ({ dark }) => dark === false), first);

	await pressCtrl(browser, { key: "=", code: "Equal", windowsVirtualKeyCode: 187 });
	const bigger = await look("the bigger text", ({ uiFontSize }) => uiFontSize !== first["uiFontSize"]);
	assert.equal(Math.round(Number(bigger["uiFontSize"]) * 10) / 10, 17.6);
	assert.deepEqual(Object.keys(bigger).toSorted(), Object.keys(first).toSorted(), "the whole look, not what changed");
	assert.equal(bigger["surface0"], first["surface0"]);

	const fonts = () => host.told.map(({ input }) => inputOf(input)["font"]).filter((font) => font !== undefined);
	await host.tells("both fonts", () => fonts().length === 2);
	assert.deepEqual(
		fonts().toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
		[
			{ family: "Niphra Mono", weight: "200 700", status: "loaded" },
			{ family: "Niphra Sans", weight: "200 800", status: "loaded" },
		],
	);
	assert.equal(new Set(looks().map(({ page: each }) => each)).size, 1, "the same page all along");

	// As it was, for the next case.
	await pressCtrl(browser, { key: "0", code: "Digit0", windowsVirtualKeyCode: 48 });
	await pickTheme(browser, "System");
	await browser.colorScheme("light");
	await look("the look of the start", (theme) => JSON.stringify(theme) === JSON.stringify(first));
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(server.errors, []);
});

/** Pi's page keeps all it notes of its requests: by default a browser stops at 250, fewer than Pi's own. */
const NOTES_ALL = "performance.setResourceTimingBufferSize(10_000)";
/** The bytes of each page of Raven's that Pi's page fetched since it was opened. */
const FETCHED = `performance.getEntriesByType("resource")
	.filter(({ name, initiatorType }) => initiatorType === "fetch" && new URL(name).pathname.startsWith("/x/regolith.raven/"))
	.map(({ decodedBodySize }) => decodedBodySize)`;
/** What the browser keeps of all that Pi's page put in its caches. */
const KEPT = `Promise.all((await caches.keys()).map(async (name) => {
	const cache = await caches.open(name);
	return Promise.all((await cache.keys()).map(async (request) => {
		const answer = await cache.match(request);
		return { url: request.url, headers: JSON.stringify([...request.headers, ...answer.headers]), body: await answer.text() };
	}));
})).then((all) => all.flat())`;
const KEPT_BROKEN = `(await ${KEPT}).filter(({ body }) => body === "<p>broken")`;
type Kept = { readonly url: string; readonly headers: string; readonly body: string };
const kept = (browser: Browser) => browser.evaluate<readonly Kept[]>(`(async () => ${KEPT})()`);
/** Waits until the browser keeps `count` pages of Raven's: it stores them beside showing them. */
const keeps = (browser: Browser, count: number) =>
	browser.evaluate(`(async () => {
		for (const end = performance.now() + 5000; ; await new Promise(requestAnimationFrame)) {
			const found = (await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).length)))
				.reduce((sum, each) => sum + each, 0);
			if (found === ${count}) return;
			if (performance.now() > end) throw new Error("the browser keeps " + found + " pages, not ${count}");
		}
	})()`);
const PAGE_BYTES = 300_000;

/** A session in a browser that keeps nothing of Raven yet. */
async function openedAnew() {
	const app = await opened([]);
	await app.browser.call("Page.addScriptToEvaluateOnNewDocument", { source: NOTES_ALL });
	await app.browser.evaluate(
		`(async () => { ${NOTES_ALL}; for (const name of await caches.keys()) await caches.delete(name); })()`,
	);
	return app;
}

/** The same with the pane open, and a wait for its `count`th page. */
async function firstOpened() {
	const app = await openedAnew();
	const { browser } = app;
	await add(browser);
	const { host } = await shown();
	/** What the `count`th page told; no other started since. */
	const loaded = async (count: number, program = host) => {
		await program.tells(`page ${count}`, () => shows(program).length >= count);
		assert.equal(shows(program).length, count);
		return shows(program)[count - 1]!;
	};
	const fetched = () => browser.evaluate<readonly number[]>(FETCHED);
	const reload = () => browser.click("[data-raven-reload]");
	/** Makes the folder's file `name` say `text`, for the case. */
	const say = async (name: "revision" | "ui", text: string) => {
		await writeFile(join(folder, name), text);
		after(() => rm(join(folder, name), { force: true }));
	};
	return { ...app, host, loaded, fetched, reload, say };
}

const SHOWN = { title: "A stand-in review", ui: "first", review: "first", isolated: true, wasm: true };

it("keeps Raven's page in the browser, but nothing of the review or of who may see it", async () => {
	const { browser, server, host, loaded, fetched, reload, say } = await firstOpened();
	assert.deepEqual(await loaded(1), SHOWN);
	const sizes = await fetched();
	assert.equal(sizes.length, 1);
	assert.ok(sizes[0]! > PAGE_BYTES, "the whole page");
	await keeps(browser, 1);

	await say("revision", "second");
	await reload();
	assert.deepEqual(await loaded(2), { ...SHOWN, review: "second" });
	assert.equal((await fetched()).length, 1, "not fetched again");

	// Pi's page anew, with the pane where it was.
	await say("revision", "third");
	await browser.reload();
	// Navigation can outlast the host's grace period. Wait for the restored frame before looking up its host.
	await browser.wait(is(FRAME));
	const active = await raven.running("host");
	assert.deepEqual(await loaded(active === host ? 3 : 1, active), { ...SHOWN, review: "third" });
	assert.deepEqual(await fetched(), []);

	const all = await kept(browser);
	assert.equal(all.filter(({ body }) => body.includes("Raven stand-in")).length, 1);
	for (const { url, headers, body } of all) {
		assert.ok(!/token/i.test(url + headers), "no address that signs in");
		assert.ok(!body.includes("A stand-in review"), "no review");
	}
	await rm(join(folder, "revision"));
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(server.errors, []);
});

it("fetches the page again once Raven has another, or the kept one is broken", async () => {
	const { browser, server, loaded, fetched, reload, say } = await firstOpened();
	await loaded(1);
	const versions = ["second", "third", "fourth"];
	for (const [at, ui] of versions.entries()) {
		await say("ui", ui);
		await reload();
		assert.deepEqual(await loaded(at + 2), { ...SHOWN, ui });
		assert.equal((await fetched()).length, at + 2);
		// A few, for machines with different Ravens, and never more.
		await keeps(browser, Math.min(at + 2, 3));
	}

	await browser.evaluate(`(async () => {
		for (const name of await caches.keys()) {
			const cache = await caches.open(name);
			for (const request of await cache.keys()) await cache.put(request, new Response("<p>broken"));
		}
	})()`);
	await reload();
	assert.deepEqual(await loaded(5), { ...SHOWN, ui: "fourth" });
	assert.equal((await fetched()).length, 5);
	await browser.evaluate(`(async () => {
		for (const end = performance.now() + 5000; (${KEPT_BROKEN}).length > 2; await new Promise(requestAnimationFrame))
			if (performance.now() > end) throw new Error("the broken page is still kept");
	})()`);
	await reload();
	await loaded(6);
	assert.equal((await fetched()).length, 5, "kept again");
	await rm(join(folder, "ui"));
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(server.errors, []);
});

it("shows the review where the browser keeps nothing, and in a frame that Pi put elsewhere", async () => {
	const { browser, server, loaded, reload } = await firstOpened();
	await loaded(1);
	// As a pane that is moved: the browser loads its frame again, whose address is used up.
	await browser.evaluate(
		`(() => { const frame = document.querySelector("${FRAME}"); frame.parentElement.append(frame); })()`,
	);
	assert.deepEqual(await loaded(2), SHOWN);
	await browser.evaluate(`CacheStorage.prototype.open = CacheStorage.prototype.match = async () => {
		throw new DOMException("no storage", "SecurityError");
	}`);
	await reload();
	assert.deepEqual(await loaded(3), SHOWN);
	// It works as any other, and is still the only one.
	await browser.click(FRAME);
	await browser.settled(CONFIRM);
	await browser.click(CANCEL);
	await browser.wait(isNot(CONFIRM));
	await loaded(3);

	// Nor can the page be fetched: the person hears of it, and trying again needs neither.
	await browser.evaluate("window.fetch = async () => { throw new TypeError('no network'); }");
	await reload();
	await browser.click("[data-raven-retry]");
	assert.deepEqual(await loaded(4), SHOWN);
	assert.ok(await browser.evaluate(isNot("[data-raven-error]")));
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(server.errors, []);
});

it("lets the repository's programs run only once the person agrees", async () => {
	const { browser, server } = await opened([]);
	await add(browser);
	const { host } = await shown();
	const trusted = ({ method, input }: Told) =>
		method === "rpc" && (input as { method?: unknown }).method === "lsp.trust";
	await pressTrust(browser);
	await browser.settled(TRUST);
	await browser.click(`${TRUST} [data-things-confirm-cancel]`);
	await host.tells("the frame's refusal", ({ input }) => inputOf(input)["refused"] === true);
	await browser.wait(isNot(TRUST));
	assert.ok(!host.told.some(trusted), "Raven hears nothing of it");
	await pressTrust(browser);
	await browser.settled(TRUST);
	await browser.click(`${TRUST} [data-things-confirm-go]`);
	const { input } = await host.tells("the person's yes", trusted);
	assert.deepEqual(input, { method: "lsp.trust", input: { changeSetId: "change-1", allowed: true } });
	await browser.wait(isNot(TRUST));
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(server.errors, []);
});

it("says that Raven is too old, and shows the review once there is a newer one", async () => {
	const { browser } = await opened([]);
	const update = await raven.old();
	await add(browser);
	await browser.wait(is("[data-raven-error]"));
	assert.match(await browser.text("[data-raven-error]"), /Update it/);
	await update();
	await browser.click("[data-raven-retry]");
	await shown();
	await browser.wait(isNot("[data-raven-error]"));
	assert.deepEqual(browser.errors, []);
});

it("leaves no program when the session's worker is killed, and goes on in the open pane on a new one", async () => {
	const { browser, worker } = await opened([]);
	await add(browser);
	const { host, server: language } = await shown();
	// Neither ends by itself: what ends them is the machine's own cleanup of the process group.
	await host.hang();
	process.kill(await worker(), "SIGKILL");
	await Promise.all([host.gone("the host"), language.gone("its language server")]);
	// The page in the frame is still there, and what it asks next starts Raven anew.
	await browser.click(FRAME);
	const again = await raven.running("host");
	await raven.running("server");
	await again.tells("the frame's next question", ({ method }) => method === "prepare");
	await browser.settled(CONFIRM);
	assert.equal(raven.alive(), 2, "one host and its language server");
});

/** The path of a Raven to try the same with, where somebody has one. */
const { RAVEN_BIN } = process.env;

it(
	"leaves nothing of a real Raven when the session's worker is killed",
	{ skip: RAVEN_BIN === undefined && "RAVEN_BIN names no raven" },
	async (test) => {
		const git = (...args: readonly string[]) =>
			execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: folder });
		git("init", "-q", "-b", "main");
		await writeFile(join(folder, "go.mod"), "module example.com/a\n\ngo 1.22\n");
		await writeFile(join(folder, "a.go"), "package a\n\nfunc One() int { return 1 }\n");
		git("add", ".");
		git("commit", "-qm", "first");
		await writeFile(join(folder, "a.go"), "package a\n\nfunc One() int { return 1 + 1 }\n");
		test.after(await raven.real(RAVEN_BIN!));
		const { browser, worker } = await openedAnew();
		await add(browser);
		// Raven starts it for the files of the review its page opened, so all of the way to the page works.
		const language = await raven.running("server");
		const { pid, parent, group } = language.told[0] as { pid: number; parent: number; group: number };
		assert.notEqual(group, pid, "the language server leads no process group of its own");
		assert.ok(await browser.evaluate(is(FRAME)));
		// Its page says that it listens once its WebAssembly runs: from the browser's own copy too.
		const [bytes, ...more] = await browser.evaluate<readonly number[]>(FETCHED);
		assert.ok(bytes! > PAGE_BYTES && more.length === 0);
		await browser.evaluate(`window.listens = new Promise((heard) => addEventListener("message", ({ data }) => {
			if (data?.kind === "raven.ready") heard(true);
		})), 0`);
		await keeps(browser, 1);
		await browser.click("[data-raven-reload]");
		assert.equal(await browser.evaluate("window.listens"), true);
		assert.equal((await browser.evaluate<readonly number[]>(FETCHED)).length, 1);
		await picture(browser, "raven-real");
		process.kill(await worker(), "SIGKILL");
		await language.gone("the language server");
		await ended(parent);
		await ended(group);
	},
);
