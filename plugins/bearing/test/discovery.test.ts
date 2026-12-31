import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import { runRoam } from "../../../shared/roam.ts";
import type { Pull } from "../contract.ts";
import { Commands, inspect } from "../discovery.ts";

const at = { root: "/repo", main: "/repo", branch: "api", repository: "org/app", revision: "abcd1234" };
const url = (n: number) => `https://github.com/org/app/pull/${n}`;
const pr = (n: number) => ({ url: url(n), state: "OPEN", title: `Layer ${n}`, isDraft: false });
const old: Pull = { url: url(1), state: "OPEN", title: "Previous", branch: "old", active: true, current: true };
const ok = (data: unknown) => ({ code: 0, stdout: JSON.stringify(data) });
const missing = { code: 2, stdout: "" };
function read(history: Pull[], answers: Record<string, ReturnType<typeof ok>>, branch = "api") {
	const commands = Commands.of({
		run: ([program, command]) =>
			Effect.sync(() => {
				assert.equal(program, "gh");
				const response = answers[command ?? ""];
				assert.ok(response, `Unexpected gh ${command}`);
				return response;
			}),
	});
	return runRoam(
		inspect(history, { ...at, branch }).pipe(Effect.provideService(Commands, commands)),
		BACKGROUND_CONTEXT,
	);
}
const stack = ok({
	currentBranch: "api",
	trunk: "main",
	branches: [{ name: "auth", pr: pr(2) }, { name: "api", pr: pr(3) }, { name: "no-pr" }],
});
it("keeps stack order and refreshes earlier PRs after leaving the stack", async () => {
	const first = await read([old, { ...old, url: url(3).toUpperCase() }], {
		stack,
		api: ok({
			data: {
				r0: { pullRequest: pr(2) },
				r1: { pullRequest: { ...pr(3), isDraft: true } },
				r2: { pullRequest: { ...pr(1), state: "MERGED" } },
			},
		}),
	});
	assert.equal(first.stack, true);
	assert.equal(first.unavailable, false);
	assert.deepEqual(
		first.pulls.map((p) => [p.url, p.title, p.current, p.active, p.state]),
		[
			[url(2), "Layer 2", false, true, "OPEN"],
			[url(3), "Layer 3", true, true, "DRAFT"],
			[url(1), "Layer 1", false, false, "MERGED"],
		],
	);
	const second = await read(
		first.pulls,
		{
			stack: missing,
			pr: ok([]),
			api: ok({ data: { r0: { pullRequest: { ...pr(2), state: "MERGED" } }, r1: { pullRequest: pr(3) } } }),
		},
		"main",
	);
	assert.equal(second.stack, false);
	assert.deepEqual(
		second.pulls.map((p) => [p.state, p.active, p.current]),
		[
			["MERGED", false, false],
			["OPEN", false, false],
			["MERGED", false, false],
		],
	);
});
it("does not treat every stack rooted on main or forks with a branch called main as session work", async () => {
	const result = await read(
		[],
		{
			stack: ok({ currentBranch: "main", branches: [{ name: "other", pr: pr(2) }] }),
			pr: ok([
				{ ...pr(1), isCrossRepository: true },
				{ ...pr(3), isCrossRepository: false },
			]),
		},
		"main",
	);
	assert.equal(result.stack, false);
	assert.deepEqual(
		result.pulls.map((p) => p.url),
		[url(3)],
	);
});
it("retains the last known title and history offline, without accepting unsafe links", async () => {
	const failed = { code: 4, stdout: "" };
	const result = await read([old], {
		stack: failed,
		pr: ok([{ ...pr(3), url: "javascript:alert(1)", isCrossRepository: false }]),
		api: failed,
	});
	assert.equal(result.unavailable, true);
	assert.deepEqual(result.pulls, [{ ...old, current: false, active: false }]);
});
it("never invokes gh on a detached HEAD without history", async () => {
	assert.deepEqual((await read([], {}, "")).pulls, []);
});
