// The plugin in the whole app: what is followed from the composer's button, ⌘K and the VS Code pane, on this computer
// and over SSH, and the question before it. In a real browser, on a real Pi with this plugin.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type IdOf,
	type ThingId,
	withTicks,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { SshHost } from "@earendil-works/pi-roam/v1/ssh";
import { DESKTOP, type OpenedPage, openPage, owner, SHOTS, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";

const REPOSITORY = await pluginRepository("vscode");

/** The plugin of `embedder.tsx`, in a folder of its own: no plugin may lie inside another. */
const EMBEDDER = await mkdtemp(join(tmpdir(), "vscode-embedder-"));
after(() => rm(EMBEDDER, { recursive: true, force: true }));
await copyFile(join(import.meta.dirname, "embedder.tsx"), join(EMBEDDER, "web.tsx"));
await writeFile(
	join(EMBEDDER, "plugin.json"),
	JSON.stringify({ name: "regolith.vscode-embedder", version: "0.1.0", title: "Embedder", description: "A test's." }),
);

/** A repository with a changed, a deleted and a new file. */
const folder = await realpath(await mkdtemp(join(tmpdir(), "vscode page #1 ")));
after(() => rm(folder, { recursive: true, force: true }));
const git = (...args: readonly string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
		cwd: folder,
		stdio: "pipe",
	});
git("init", "-q", "-b", "main");
await writeFile(join(folder, "a.ts"), "one\ntwo\nthree\nfour\n");
await writeFile(join(folder, "gone.ts"), "gone\n");
git("add", ".");
git("commit", "-qm", "first");
await writeFile(join(folder, "a.ts"), "one\ntwo\nTHREE\nfour\n");
await rm(join(folder, "gone.ts"));

/** Another repository, on a branch of more commits than Pi lists: `b.ts` in the first, `c.ts` in the last. */
const long = await realpath(await mkdtemp(join(tmpdir(), "vscode-long-")));
after(() => rm(long, { recursive: true, force: true }));
const COMMITS = 205;
const commit = (ref: string, file?: string) =>
	`commit refs/heads/${ref}\ncommitter t <t@example.com> 1700000000 +0000\ndata 1\nx\n` +
	(file === undefined ? "" : `M 100644 inline ${file}\ndata 2\nx\n\n`);
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: long });
execFileSync("git", ["fast-import", "--quiet"], {
	cwd: long,
	input: [
		commit("main", "a.ts"),
		"reset refs/heads/work\nfrom refs/heads/main\n\n",
		commit("work", "b.ts"),
		...Array.from({ length: COMMITS }, () => commit("work")),
		commit("work", "c.ts"),
	].join(""),
});
execFileSync("git", ["checkout", "-q", "work"], { cwd: long });

let page: OpenedPage | undefined;
const display = process.env["DISPLAY"];
const overSsh = process.env["SSH_CONNECTION"];
beforeEach(() => {
	delete process.env["SSH_CONNECTION"];
});
afterEach(async () => {
	await page?.close(context);
	page = undefined;
	restore("DISPLAY", display);
	restore("SSH_CONNECTION", overSsh);
});
function restore(name: string, value: string | undefined) {
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
}

/** A session at the folder, on a server with someone at it (`display`) or not, built-in plugins `without` left out. */
async function opened({
	attended,
	without = [],
	at = folder,
}: {
	readonly attended: boolean;
	readonly without?: readonly string[];
	readonly at?: string;
}) {
	restore("DISPLAY", attended ? ":0" : undefined);
	restore("WAYLAND_DISPLAY", undefined);
	page = await openPage({ plugins: [REPOSITORY, EMBEDDER], leaveOut: without, as: owner, viewport: DESKTOP }, context);
	const { server, as, browser } = page;
	const things = await thingsStore(server.host, context);
	const by = { kind: "person", person: as.person } as const;
	const device = (await things.placesIn(things.pi, context)).find((place) => place.kind === ThisDevice.name);
	assert.ok(device !== undefined);
	const session = await things.makeWorkspace(
		{
			kind: SessionWorkspace.name,
			workspace: things.pi,
			name: "Work",
			input: { location: { kind: "folder", location: { machine: device.thing, folder: at } } },
			by,
		},
		context,
	);
	const box = await things.make(
		{
			kind: SshHost.name,
			workspace: things.pi,
			name: "Box",
			input: { address: { host: "box.example.com" }, hostKeys: [], signIn: { kind: "system" } },
			by,
		},
		context,
	);
	const show = (...piece: readonly string[]) => go(address(things.pi, session, piece));
	/** The session inside a view of the test's own plugin. */
	const embed = (view: string) => go(`/w/${things.pi}/${session}?view=regolith.vscode-embedder.${view}`);
	const go = async (path: string) => {
		await page?.open(path);
		await browser.wait(is(BUTTON));
		// A link to another app would leave the browser: noted here instead.
		await browser.evaluate(`(() => {
			window.followed = [];
			HTMLAnchorElement.prototype.click = function () { window.followed.push(this.href); };
		})()`);
	};
	await show();
	assert.deepEqual(server.errors, []);
	return { browser, server, session, things, device: device.thing, box, show, embed };
}

type Opened = Awaited<ReturnType<typeof opened>>;

const address = (pi: WorkspaceId, session: WorkspaceId, piece: readonly string[]) =>
	`/w/${pi}/${session}${piece.length === 0 ? "" : `/-/${piece.map(encodeURIComponent).join("/")}`}?app=pi.coding.app`;
const filePiece = (machine: ThingId, path: string) => [
	"~side",
	"pi.files.file",
	machine,
	...path.split("/").filter((name) => name !== ""),
];

const BUTTON = "[data-vscode-button]";
const FOLDER = '[data-vscode-menu] [data-vscode-open="folder"]';
const FILE = '[data-vscode-menu] [data-vscode-open="file"]';
const SAVE = "[data-vscode-save]";
const is = (selector: string) => `document.querySelector(${JSON.stringify(selector)}) !== null`;
const isNot = (selector: string) => `document.querySelector(${JSON.stringify(selector)}) === null`;
const escaped = encodeURIComponent;
const local = `vscode://file${folder.split("/").map(escaped).join("/")}`;
const remote = (host: string) => local.replace("vscode://file", `vscode://vscode-remote/ssh-remote+${host}`);

async function menu({ browser }: Opened) {
	await browser.click(BUTTON);
	await browser.settled("[data-vscode-menu]");
}

/** The one link followed since the last time. */
async function followed({ browser }: Opened): Promise<unknown> {
	await browser.wait("window.followed.length > 0");
	return browser.evaluate("window.followed.splice(0).join(' ')");
}

/** Picks command `title` in ⌘K. */
async function command({ browser }: Opened, title: string) {
	const row = `[data-command-row=${JSON.stringify(title)}]`;
	// Inside a menu still closing, a key reaches the page's own commands alone.
	await browser.wait(isNot("[data-vscode-menu]"));
	const key = { key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 };
	await browser.call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
	await browser.call("Input.dispatchKeyEvent", { type: "keyUp", ...key });
	await browser.wait(is("[data-command-menu] input"));
	await browser.settled("[data-command-menu] input");
	await browser.type("[data-command-menu] input", title);
	await browser.click(row);
}

function noErrors({ browser, server }: Opened) {
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(server.errors, []);
}

it("opens the folder, the shown file and a changed file on this computer, unasked", async () => {
	const app = await opened({ attended: true });
	const { browser, device, show } = app;
	await menu(app);
	assert.match(await browser.text("[data-vscode-target]"), /This device: on your computer/);
	assert.ok(await browser.evaluate(isNot(FILE)), "no file is shown");
	await browser.screenshot(`${SHOTS}/vscode-menu.png`);
	await browser.click(FOLDER);
	assert.equal(await followed(app), `${local}/?windowId=_blank`);

	await command(app, "Open folder in VS Code");
	assert.equal(await followed(app), `${local}/?windowId=_blank`);

	await show(...filePiece(device, `${folder}/a.ts`));
	await menu(app);
	await browser.click(FILE);
	assert.equal(await followed(app), `${local}/a.ts`);
	await command(app, "Open the shown file in VS Code");
	assert.equal(await followed(app), `${local}/a.ts`);

	await menu(app);
	await browser.click('[data-vscode-open="change"]');
	await browser.wait(is('[data-vscode-change="a.ts"]'));
	await browser.screenshot(`${SHOTS}/vscode-pane.png`);
	assert.ok(
		await browser.evaluate(
			`document.querySelector('[data-vscode-change="gone.ts"]').matches(":disabled, [aria-disabled=true], :has(:disabled)")`,
		),
		"a deleted file has nothing to open",
	);
	await browser.click('[data-vscode-change="a.ts"]');
	assert.equal(await followed(app), `${local}/a.ts:3`);
	noErrors(app);
});

it("asks first where nothing proves it, remembers the answer in this browser, and changes it", async () => {
	const app = await opened({ attended: false });
	const { browser } = app;
	await menu(app);
	assert.match(await browser.text("[data-vscode-target]"), /asks where first/);
	await browser.click(FOLDER);
	await browser.settled(SAVE);
	const field = "[data-vscode-address] input, input[data-vscode-address]";
	assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(field)}).value`), hostname());
	await browser.screenshot(`${SHOTS}/vscode-question.png`);
	assert.deepEqual(await browser.evaluate("window.followed.length"), 0, "a guess opens nothing");
	await browser.type(field, "no host ");
	await browser.wait(`document.querySelector(${JSON.stringify(SAVE)}).disabled`);
	await browser.escape();
	await browser.wait(isNot(SAVE));
	await menu(app);
	await browser.click(FOLDER);
	await browser.settled(SAVE);
	await browser.type(field, "ann@");
	await browser.click(SAVE);
	const hex = Buffer.from(JSON.stringify({ hostName: hostname(), user: "ann" })).toString("hex");
	assert.equal(await followed(app), `${remote(hex)}/?windowId=_blank`);

	await app.show();
	await menu(app);
	assert.match(await browser.text("[data-vscode-target]"), new RegExp(`ann@${hostname()} over SSH`));
	await browser.click("[data-vscode-choose]");
	await browser.settled(SAVE);
	await browser.click('[data-vscode-choice="local"]');
	await browser.click(SAVE);
	await browser.wait(isNot(SAVE));
	await menu(app);
	assert.match(await browser.text("[data-vscode-target]"), /on your computer/);
	await browser.click(FOLDER);
	assert.equal(await followed(app), `${local}/?windowId=_blank`, "only the choice was made before");
	noErrors(app);
});

it("opens a file shown from another machine there, not where the conversation works", async () => {
	const app = await opened({ attended: true });
	const { browser, box, show } = app;
	await show(...filePiece(box, "/srv/web/Makefile"));
	await menu(app);
	await browser.wait(is("[data-vscode-file-target]"));
	assert.match(await browser.text("[data-vscode-target]"), /This device: on your computer/);
	assert.match(await browser.text("[data-vscode-file-target]"), /Box: on box\.example\.com over SSH/);
	await browser.click(FILE);
	assert.equal(await followed(app), "vscode://vscode-remote/ssh-remote+box.example.com/srv/web/Makefile:1");
});

it("shows the main conversation's changes from \u2318K, not a subagent's shown before", async () => {
	const app = await opened({ attended: true });
	const { browser, server, device, session, things, show } = app;
	const agent = (await things.placesIn(session, context)).find((place) => place.kind === AgentKind.name);
	const subagent = "9" as ConversationKey;
	await server.host.root(async (ctx) => {
		const held = await ctx.get(AgentKind.contract, {
			workspace: session,
			thing: agent?.thing as IdOf<typeof AgentKind>,
		});
		await withTicks(held, "spawn")?.addAgent(
			{ conversation: subagent, name: "scout", location: { machine: device as MachineId, folder: long } },
			ctx,
		);
	}, context);
	await show("~side", "regolith.vscode.pane", subagent);
	await browser.wait(is('[data-vscode-change="c.ts"]'));
	assert.match(await browser.text("[data-vscode-pane]"), /Only the newest 200 commits/, "its branch is cut");
	assert.ok(await browser.evaluate(isNot('[data-vscode-change="b.ts"]')), "changed before those");

	await browser.click("[data-composer-field]");
	await browser.wait(`!location.pathname.includes("~side")`);
	await command(app, "Open a changed file in VS Code…");
	await browser.wait(is('[data-vscode-change="a.ts"]'));
	assert.ok(await browser.evaluate(isNot('[data-vscode-change="c.ts"]')));
	assert.doesNotMatch(await browser.text("[data-vscode-pane]"), /Only the newest 200 commits/);
	noErrors(app);
});

it("says that changed files can't be read without Pi's version control plugin, and opens the folder", async () => {
	const app = await opened({ attended: true, without: ["vcs"] });
	const { browser, show } = app;
	await show("~side", "regolith.vscode.pane");
	await browser.wait(is("[data-vscode-pane] [data-error-line]"));
	assert.ok(await browser.evaluate(isNot("[data-vscode-refresh]")));
	await browser.screenshot(`${SHOTS}/vscode-no-review.png`);
	await browser.click('[data-vscode-pane] [data-vscode-open="folder"]');
	assert.equal(await followed(app), `${local}/?windowId=_blank`);
});

const PICKER = "[data-files-picker=file]";
const OTHER = '[data-vscode-menu] [data-vscode-open="other"]';

it("opens a file picked from the conversation's folder, and nothing once cancelled", async () => {
	const app = await opened({ attended: true });
	const { browser } = app;
	await menu(app);
	await browser.click(OTHER);
	await browser.settled(`${PICKER} [data-files-entry="a.ts"]`);
	await browser.escape();
	await browser.wait(isNot(PICKER));
	await command(app, "Open another file in VS Code…");
	await browser.settled(`${PICKER} [data-files-entry="a.ts"]`);
	assert.equal(await browser.evaluate("window.followed.length"), 0);
	await browser.click(`${PICKER} [data-files-entry="a.ts"]`);
	assert.equal(await followed(app), `${local}/a.ts`);
	await browser.wait(isNot(PICKER));
	noErrors(app);
});

for (const view of ["card", "frame"])
	it(`opens a picked file from a session inside another app's ${view}, after its question`, async () => {
		const app = await opened({ attended: false });
		const { browser, embed } = app;
		await embed(view);
		await menu(app);
		await browser.screenshot(`${SHOTS}/vscode-embedded-${view}.png`);
		await browser.click(OTHER);
		await browser.click(`${PICKER} [data-files-entry="a.ts"]`);
		await browser.settled(SAVE);
		await browser.click(SAVE);
		assert.equal(await followed(app), `${remote(hostname())}/a.ts:1`);
		noErrors(app);
	});
