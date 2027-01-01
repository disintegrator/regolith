import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type IdOf } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, openPage, owner, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
const repository = await pluginRepository("worktrees");
const directory = await realpath(await mkdtemp(join(tmpdir(), "trees-")));
after(() => rm(directory, { recursive: true, force: true }));
const folder = join(directory, "sample project");
await mkdir(folder);
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args], {
		cwd,
		encoding: "utf8",
		timeout: 2000,
	}).trim();
git(folder, "init", "-q", "-b", "main");
git(folder, "commit", "--allow-empty", "-qm", "base");

it("retries setup, snapshots teardown on creation and only cleans on deletion, retrying forced removal after unlocking", async (t) => {
	const page = await openPage({ plugins: [repository], as: owner, viewport: DESKTOP }, context);
	const { browser, server } = page;
	try {
		const things = await thingsStore(server.host, context);
		const project = await things.makeWorkspace(
			{
				workspace: things.pi,
				kind: Project.name,
				name: "Example",
				input: { folder },
				by: { kind: "person", person: page.as.person },
			},
			context,
		);
		await page.open("/?app=pi.coding.app");
		assert.deepEqual(server.errors, []);
		const row = `[data-coding-row="${project}"]`;
		const openForm = async () => {
			await browser.settled(row);
			await browser.evaluate(
				`document.querySelector('${row}').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:60,clientY:130}))`,
			);
			await browser.click('[data-coding-action="regolith.worktrees.new"]');
			await browser.settled("[data-sheet-frame] input");
		};
		await openForm();
		const branch = await browser.evaluate<string>(`document.querySelector("[data-sheet-frame] input").value`);
		assert.match(branch, /^[a-z]+-[a-z]+$/u);
		const teardown = "pwd >> ../torn-down; rm marker ready";
		await browser.type("[data-worktree-teardown]", teardown);
		await browser.type(
			"[data-worktree-setup]",
			"test -f marker || { touch marker; echo setup-failed >&2; exit 1; }; pwd > ready",
		);
		await browser.click("[data-start-worktree]");
		await browser.wait(
			`document.body.innerText.includes('Run setup and open session') && document.body.innerText.includes('setup-failed')`,
		);
		assert.deepEqual(await things.children(project, context), []);
		await browser.click("[data-start-worktree]");
		await browser.wait(`location.href.includes('${project}') && !document.querySelector('[data-start-worktree]')`);
		const children = await things.children(project, context);
		assert.equal(children.length, 1);
		assert.equal(children[0]?.kind, SessionWorkspace.name);
		const entries = await readdir(directory);
		assert.equal(entries.length, 2);
		const tree = join(directory, entries.find((name) => name.includes(".wt-")) ?? "");
		assert.equal((await readFile(join(tree, "ready"), "utf8")).trim(), tree);
		assert.equal(git(tree, "branch", "--show-current"), branch);
		assert.equal(git(folder, "branch", "--show-current"), "main");
		const session = children[0]?.workspace;
		assert.ok(session);
		const agent = (await things.placesIn(session, context)).find((place) => place.kind === AgentKind.name);
		assert.ok(agent);
		await server.host.root(async (ctx) => {
			const held = await ctx.get(AgentKind.contract, {
				workspace: session,
				thing: agent.thing as IdOf<typeof AgentKind>,
			});
			assert.equal(held.location.value?.folder, tree);
		}, context);
		await browser.reload();
		await openForm();
		assert.match(
			await browser.evaluate<string>(`document.querySelector('[data-worktree-setup]').value`),
			/test -f marker/,
		);
		assert.equal(await browser.evaluate(`document.querySelector('[data-worktree-teardown]').value`), teardown);
		// Changing defaults must not change the teardown that goes with the previous setup.
		await browser.type("[data-worktree-teardown]", "exit 1; ");
		await browser.click("[data-save-scripts]");
		await browser.wait(`document.body.innerText.includes('Defaults saved')`);
		await browser.escape();
		await browser.wait(`!document.querySelector('[data-save-scripts]')`);
		await page.open("/?app=pi.coding.app");
		await things.setArchived({ parent: project, workspace: session, archived: true }, context);
		assert.deepEqual(await readdir(directory), entries);
		git(folder, "worktree", "lock", tree);
		await writeFile(join(tree, "dirty"), "discard on retry");
		await things.removeWorkspace({ workspace: session }, context);
		const log = join(directory, "torn-down");
		await t.waitFor(async () => assert.equal((await readFile(log, "utf8")).trim(), tree), { timeout: 1500 });
		assert.equal(await readFile(join(tree, "dirty"), "utf8"), "discard on retry");
		await openForm();
		await browser.wait(`document.body.innerText.includes('Teardown finished')`);
		git(folder, "worktree", "unlock", tree);
		await browser.click("[data-retry-cleanup]");
		await browser.wait(`!document.querySelector('[data-retry-cleanup]')`);
		assert.equal((await readFile(log, "utf8")).trim(), tree);
		assert.equal((await readdir(directory)).includes(tree.slice(directory.length + 1)), false);
		assert.equal(git(folder, "rev-parse", branch), git(folder, "rev-parse", "main"));
		assert.deepEqual(browser.errors, []);
		assert.deepEqual(server.errors, []);
	} catch (error) {
		console.log(await browser.evaluate("document.body.innerText"), browser.errors, server.errors);
		throw error;
	} finally {
		await page.close(context);
	}
});
