// The real composer and its worker, reading a linked worktree on This device. No GitHub remote or credentials.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, openPage, owner, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";

const repository = await pluginRepository("bearing");
const directory = await realpath(await mkdtemp(join(tmpdir(), "bearing-")));
after(() => rm(directory, { recursive: true, force: true }));
const folder = join(directory, "another checkout");
const git = (...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args], {
		cwd: directory,
		stdio: "pipe",
		timeout: 2000,
	});
git("init", "-q", "-b", "main");
git("commit", "--allow-empty", "-qm", "base");
git("worktree", "add", "-b", "feature/sessions", folder);

it("shows the actual checkout of the conversation below its composer", async () => {
	const page = await openPage({ plugins: [repository], as: owner, viewport: DESKTOP }, context);
	try {
		const { server, browser } = page;
		const things = await thingsStore(server.host, context);
		const device = (await things.placesIn(things.pi, context)).find((place) => place.kind === ThisDevice.name);
		assert.ok(device);
		const session = await things.makeWorkspace(
			{
				kind: SessionWorkspace.name,
				workspace: things.pi,
				name: "Work",
				input: { location: { kind: "folder", location: { machine: device.thing, folder } } },
				by: { kind: "person", person: page.as.person },
			},
			context,
		);
		await page.open(`/w/${things.pi}/${session}?app=pi.coding.app`);
		const row = "[data-composer-below] [data-bearing]";
		await browser.wait(`document.querySelector('${row}')?.textContent.match(/feature\\/sessions|!/)`);
		assert.match(await browser.text(row), /feature\/sessions/);
		assert.match(await browser.text(row), /Linked worktree/);
		await browser.click("[data-bearing-location]");
		await browser.wait(`document.body.innerText.includes(${JSON.stringify(folder)})`);
		assert.deepEqual(server.errors, []);
	} finally {
		await page.close(context);
	}
});
