import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT, isChordError, segmentsPath } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { ChangedFile, ChangedFiles, StackRead } from "@earendil-works/pi-roam/v1/vcs";
import type { Route } from "@earendil-works/pi-roam/v1/web/kit";
import * as Effect from "effect/Effect";
import { refusal, type RoamError, runRoam } from "../../../shared/roam.ts";
import { firstChangedLine, openedChange, readChanges, Review, type SomeChanges, unfold } from "../changes.ts";
import { Desk, keepTarget, openInVsCode } from "../opening.ts";
import { shownBeside } from "../shown.ts";
import { LOCAL, type VsCodeTarget } from "../target.ts";

const machine = "machine-1" as MachineId;

describe("the desk", () => {
	function desk() {
		const followed: string[] = [];
		const kept: (readonly [MachineId, VsCodeTarget])[] = [];
		const made = Desk.of({
			follow: (link) => Effect.sync(() => void followed.push(link)),
			keep: (at, target) => Effect.sync(() => void kept.push([at, target])),
		});
		const run = <A>(effect: Effect.Effect<A, RoamError, Desk>) =>
			runRoam(Effect.provideService(effect, Desk, made), BACKGROUND_CONTEXT);
		return { followed, kept, run };
	}

	it("follows one link, and keeps a target by its machine", async () => {
		const { followed, kept, run } = desk();
		await run(openInVsCode(LOCAL, { kind: "file", path: "/w/a.ts", line: 3 }));
		await run(keepTarget(machine, LOCAL));
		assert.deepEqual(followed, ["vscode://file/w/a.ts:3"]);
		assert.deepEqual(kept, [[machine, LOCAL]]);
	});

	it("refuses a path no link names, in words the person reads", async () => {
		const { followed, run } = desk();
		await assert.rejects(run(openInVsCode(LOCAL, { kind: "file", path: "/w/12:30" })), (thrown) =>
			isChordError(thrown, "invalid"),
		);
		assert.deepEqual(followed, []);
	});
});

describe("changed files", () => {
	const at = { machine, folder: segmentsPath(["w", "sub"]) } as Location;
	const changed = (path: string, over: Partial<ChangedFile> = {}): ChangedFile => ({
		path,
		status: "modified",
		additions: 1,
		deletions: 0,
		binary: false,
		...over,
	});
	const revision = (id: string, kind: "commit" | "working") => ({
		revision: id,
		kind,
		short: id,
		title: id,
		author: "",
		at: 0,
	});
	const repository = (...revisions: readonly ReturnType<typeof revision>[]) => based("main", ...revisions);
	const based = (base: string | null, ...revisions: readonly ReturnType<typeof revision>[]) =>
		({
			kind: "repository",
			stack: {
				root: "/w",
				backend: "git",
				branch: "x",
				base: base === null ? null : { name: base, revision: "b" },
				revisions,
				cut: false,
			},
		}) as unknown as StackRead;

	function review(stack: StackRead, patch: Effect.Effect<string, RoamError> = Effect.succeed("@@ -1 +7,2 @@\n+a\n")) {
		const asked: unknown[] = [];
		const listed: ChangedFiles = { files: [changed("a.ts")], folders: [{ path: "out", files: 200 }], cut: false };
		const made = Review.of({
			stack: () => Effect.succeed(stack),
			files: (_at, range, folder) =>
				Effect.sync(() => {
					asked.push(range);
					return folder === undefined ? listed : { files: [changed("out/b.js")], folders: [], cut: false };
				}),
			patch: () => patch,
		});
		const run = <A>(effect: Effect.Effect<A, RoamError, Review>) =>
			runRoam(Effect.provideService(effect, Review, made), BACKGROUND_CONTEXT);
		return { asked, run };
	}
	const some = async (run: ReturnType<typeof review>["run"]): Promise<SomeChanges> => {
		const changes = await run(readChanges(at));
		assert.ok(changes.kind === "some");
		return changes;
	};

	it("are what isn't committed, or everything since the base when asked", async () => {
		const now = revision("now", "working");
		const commits = [revision("c2", "commit"), revision("c1", "commit")];
		const { asked, run } = review(repository(now, ...commits));
		const first = await some(run);
		assert.deepEqual([first.scope, first.scopes], ["uncommitted", ["uncommitted", "branch"]]);
		const branch = await run(readChanges(at, "branch"));
		assert.ok(branch.kind === "some" && branch.scope === "branch");
		assert.deepEqual(asked, [
			{ from: "now", to: "now" },
			{ from: "c1", to: "now" },
		]);

		const committed = review(repository(...commits));
		assert.equal((await some(committed.run)).scope, "branch", "all there is");
		assert.deepEqual(committed.asked, [{ from: "c1", to: "c2" }]);
	});

	it("say when the branch is longer than what was read, not of what isn't committed", async () => {
		const stack = repository(revision("now", "working"), revision("c1", "commit"));
		assert.ok(stack.kind === "repository");
		const { run } = review({ kind: "repository", stack: { ...stack.stack, cut: true } });
		assert.equal((await some(run)).older, false);
		const branch = await run(readChanges(at, "branch"));
		assert.ok(branch.kind === "some" && branch.older);
	});

	it("are never a whole history, where there is no base", async () => {
		const { asked, run } = review(based(null, revision("c2", "commit"), revision("c1", "commit")));
		assert.equal((await some(run)).range, undefined);
		assert.deepEqual(asked, []);
	});

	it("are none outside a repository, or with an empty stack", async () => {
		assert.deepEqual(await review({ kind: "none" }).run(readChanges(at)), { kind: "none" });
		const { asked, run } = review(repository());
		assert.deepEqual((await some(run)).listed.files, []);
		assert.deepEqual(asked, []);
	});

	it("show a new folder's once asked", async () => {
		const { run } = review(repository(revision("now", "working")));
		const { listed } = await run(unfold(await some(run), "out"));
		assert.deepEqual(listed.folders, []);
		assert.deepEqual(
			listed.files.map(({ path }) => path),
			["a.ts", "out/b.js"],
		);
	});

	it("open below the repository's root, at the first changed line", async () => {
		const { run } = review(repository(revision("now", "working")));
		assert.deepEqual(await run(openedChange(await some(run), changed("src/a.ts"))), {
			kind: "file",
			path: "/w/src/a.ts",
			line: 7,
		});
	});

	it("don't open once deleted", async () => {
		const { run } = review(repository(revision("now", "working")));
		assert.equal(await run(openedChange(await some(run), changed("a.ts", { status: "deleted" }))), undefined);
	});

	it("open without a line where the patch fails, never comes or has none", async () => {
		for (const patch of [Effect.fail(refusal("gone")), Effect.never, Effect.succeed("rename from a\n")]) {
			const { run } = review(repository(revision("now", "working")), patch);
			assert.deepEqual(await run(openedChange(await some(run), changed("a.ts"))), {
				kind: "file",
				path: "/w/a.ts",
				line: undefined,
			});
		}
	});
});

it("finds a patch's first changed line in the file as it is now", () => {
	const head = "diff --git a/a b/a\n--- a/a\n+++ b/a\n";
	assert.equal(firstChangedLine(`${head}@@ -8,4 +10,5 @@ fn\n x\n y\n+new\n z\n`), 12);
	assert.equal(firstChangedLine(`${head}@@ -8,4 +10,3 @@\n x\n-gone\n y\n`), 11);
	assert.equal(firstChangedLine(`${head}@@ -1,2 +0,0 @@\n-a\n-b\n`), 1);
	assert.equal(firstChangedLine(`${head}@@ -0,0 +1 @@\n+a\n`), 1);
	assert.equal(firstChangedLine("old mode 100644\nnew mode 100755\n"), undefined);
});

describe("what the address shows", () => {
	const session = ids.session("one");
	const at = (piece: readonly string[], workspace = session) =>
		({
			kind: "target",
			path: [workspace],
			target: { kind: "workspace", workspace },
			face: { kind: "none" },
			piece,
			stray: false,
		}) as unknown as Route;

	it("is the file in the File pane, on its own machine, its name unescaped", () => {
		assert.deepEqual(shownBeside(session, at(["~side", "pi.files.file", "m2", "w", "100%25 a.ts"])), {
			file: { machine: "m2", path: "/w/100% a.ts" },
		});
		assert.deepEqual(shownBeside(session, at(["~side", "pi.files.file", "m2", "C:", "a.ts"])), {
			file: { machine: "m2", path: "C:\\a.ts" },
		});
	});

	it("is the conversation in the Changes pane", () => {
		assert.deepEqual(shownBeside(session, at(["~side", "pi.vcs.changes", "3"])), { changesOf: "3" });
	});

	it("is nothing else", () => {
		const other = ids.session("two");
		for (const route of [
			at([]),
			at(["~side", "pi.files.pane", "m2", "w"]),
			at(["~side", "pi.files.file"]),
			at(["~side", "pi.files.file", "m2", "%zz"]),
			at(["~side", "pi.files.file", "m2", "w"], other),
			{ kind: "unknown" } as const,
		])
			assert.deepEqual(shownBeside(session, route), {});
	});
});
