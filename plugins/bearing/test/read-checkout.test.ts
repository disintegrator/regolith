import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import { runRoam } from "../../../shared/roam.ts";
import type { Pull } from "../contract.ts";
import { Commands } from "../discovery.ts";
import { readCheckout } from "../read-checkout.ts";

it("caches the stack but not HEAD, a new branch or another conversation’s updated history", async () => {
	let branch = "one";
	let head = "abc12345";
	let stacks = 0;
	const commands = Commands.of({
		run: (args) =>
			Effect.sync(() => {
				switch (args[1]) {
					case "rev-parse":
						return { code: 0, stdout: "/repo\n" };
					case "remote":
						return { code: 0, stdout: "origin\thttps://github.com/a/b.git (push)\n" };
					case "worktree":
						return { code: 0, stdout: `worktree /repo\0HEAD ${head}\0branch refs/heads/${branch}\0\0` };
					case "stack":
						stacks++;
						return { code: 2, stdout: "" };
					case "pr":
						return { code: 0, stdout: "[]" };
					default:
						throw new Error(args.join(" "));
				}
			}),
	});
	const read = readCheckout();
	const run = (history: Pull[] = [], force = false) =>
		runRoam(read(history, force).pipe(Effect.provideService(Commands, commands)), BACKGROUND_CONTEXT);
	assert.equal((await run()).branch, "one");
	head = "def45678";
	assert.equal((await run()).revision, head);
	assert.equal(stacks, 1);
	branch = "two";
	assert.equal((await run()).branch, branch);
	assert.equal(stacks, 2);
	const earlier = {
		url: "https://github.com/a/b/pull/3",
		title: "Base",
		branch: "base",
		state: "MERGED",
		active: true,
		current: true,
	};
	assert.deepEqual((await run([earlier])).pulls, [{ ...earlier, current: false, active: false }]);
	await run([earlier]);
	assert.equal(stacks, 3);
	await run([earlier], true);
	assert.equal(stacks, 4);
});
