import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import { owner, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { Worktrees } from "../contract.ts";

const repository = await pluginRepository("worktrees");
it("deletion force-removes its own dirty checkout, never a replacement at the same path and branch", async (t) => {
	const directory = await realpath(await mkdtemp(join(tmpdir(), "cleanup-")));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const folder = join(directory, "repo");
	await mkdir(folder);
	const git = (...args: string[]) =>
		execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args], {
			cwd: folder,
			stdio: "pipe",
			timeout: 2000,
		});
	git("init", "-q", "-b", "main");
	await writeFile(join(folder, "tracked"), "base");
	git("add", "tracked");
	git("commit", "-qm", "base");
	const server = await testServer({ plugins: [repository] }, context);
	t.after(() => server.close(context));
	const by = await owner(server, context);
	const things = await thingsStore(server.host, context);
	const workspace = await things.makeWorkspace(
		{
			workspace: things.pi,
			kind: Project.name,
			name: "Example",
			input: { folder },
			by: { kind: "person", person: by.person },
		},
		context,
	);
	const machine = (await things.placesIn(things.pi, context)).find((place) => place.kind === ThisDevice.name)
		?.thing as MachineId;
	const client = await server.client(by, context);
	await client.root(async (ctx) => {
		const launch = async (branch: string) => {
			const remote = await ctx.get(Worktrees, { workspace, machine, draft: branch });
			const tree = await remote.create({ folder, branch }, ctx);
			await remote.setup({ setup: "", teardown: "git branch --show-current >> ../removed" }, ctx);
			const session = await remote.start({ privateSession: false }, ctx);
			return { session, tree: tree.folder, remote };
		};
		const original = await launch("original");
		await writeFile(join(original.tree, "tracked"), "modified");
		await writeFile(join(original.tree, "untracked"), "discard");
		const replaced = await launch("replaced");
		await until(things.madePending, (pending) => pending.length === 0, within("sessions made", context));
		git("worktree", "remove", replaced.tree);
		git("worktree", "add", replaced.tree, "replaced");
		for (const { session } of [original, replaced]) await things.removeWorkspace({ workspace: session }, context);
		await t.waitFor(
			async () => {
				const files = await readdir(directory);
				assert.ok(!files.some((file) => join(directory, file) === original.tree));
				const settings = await replaced.remote.read({}, ctx);
				assert.deepEqual(
					settings.failed.map((row) => row.session),
					[replaced.session],
				);
			},
			{ timeout: 2000 },
		);
		assert.ok((await readdir(replaced.tree)).includes(".git"));
		assert.equal(await readFile(join(directory, "removed"), "utf8"), "original\n");
		assert.deepEqual(server.errors, []);
	}, context);
});
