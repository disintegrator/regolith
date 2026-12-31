// All programs run where the conversation works. Neither paths nor remote URLs with credentials go to GitHub.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Pull, Snapshot } from "./contract.ts";

export class Commands extends Context.Service<
	Commands,
	{
		readonly run: (args: readonly string[]) => Effect.Effect<{ code: number; stdout: string }>;
	}
>()("regolith/bearing/Commands") {}
export type Checkout = Pick<Snapshot, "root" | "main" | "branch" | "revision" | "repository">;
const empty: Checkout = { root: "", main: "", branch: "", revision: "", repository: "" };

// Git's machine format always lists the main worktree first. Unlike looking at .git, this works from a
// subdirectory, in a submodule, and with a separate Git directory. NUL keeps spaces and newlines intact.
export const checkout: Effect.Effect<Checkout, never, Commands> = Effect.gen(function* () {
	const { run } = yield* Commands;
	const top = yield* run(["git", "rev-parse", "--show-toplevel"]);
	if (top.code !== 0) return empty;
	const root = top.stdout.replace(/\r?\n$/, "");
	const [trees, remotes] = yield* Effect.all(
		[run(["git", "worktree", "list", "--porcelain", "-z"]), run(["git", "remote", "-v"])],
		{ concurrency: 2 },
	);
	const records = trees.stdout.split("\0\0");
	const main = records[0]?.split("\0")[0]?.slice("worktree ".length) ?? "";
	const here = records.find((record) => record.startsWith(`worktree ${root}\0`));
	const branch = here?.match(/\0branch refs\/heads\/([^\0]+)/)?.[1] ?? "";
	const hash = here?.match(/\0HEAD ([0-9a-f]+)/)?.[1] ?? "";
	const pushes = remotes.stdout.split("\n").filter((line) => line.endsWith(" (push)"));
	const preferred =
		pushes.length > 1 ? (yield* run(["git", "config", "--get", "remote.pushDefault"])).stdout.trim() : "";
	const remote = pushes.find((line) => line.startsWith(`${preferred || "origin"}\t`)) ?? pushes[0] ?? "";
	const repository =
		remote.match(
			/\t(?:https:\/\/(?:[^/@\s]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)? \(push\)$/i,
		)?.[1] ?? "";
	return { root, main, branch, revision: /^0+$/.test(hash) ? "" : hash.slice(0, 8), repository };
});

// Only canonical GitHub PR links are usable, both for displaying and as identifiers in the batch query below.
const link = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)$/i;
const url = Schema.String.check(Schema.isPattern(link));
const stackData = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({
			currentBranch: Schema.String,
			branches: Schema.Array(
				Schema.Struct({ name: Schema.String, pr: Schema.optional(Schema.Struct({ url, state: Schema.String })) }),
			),
		}),
	),
);
const fields = { url, state: Schema.String, title: Schema.String, isDraft: Schema.Boolean };
const branchData = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Array(Schema.Struct({ ...fields, isCrossRepository: Schema.Boolean }))),
);
const details = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({
			data: Schema.Record(
				Schema.String,
				Schema.NullOr(Schema.Struct({ pullRequest: Schema.NullOr(Schema.Struct(fields)) })),
			),
		}),
	),
);
function status(pr: { state: string; isDraft: boolean }) {
	return pr.state === "OPEN" && pr.isDraft ? "DRAFT" : pr.state;
}

// Refresh old PRs too, even after a branch has gone. One request for the stack and session history, not one per layer.
const refresh = Effect.fnUntraced(function* (pulls: Pull[]) {
	const { run } = yield* Commands;
	const pending = pulls.filter((p) => p.state !== "MERGED" || !p.title);
	let complete = true;
	for (let start = 0; start < pending.length; start += 40) {
		const batch = pending.slice(start, start + 40);
		const query = batch
			.map((pr, i) => {
				const parts = link.exec(pr.url);
				if (!parts) return "";
				return `r${i}:repository(owner:"${parts[1]}",name:"${parts[2]}"){pullRequest(number:${parts[3]}){url state title isDraft}}`;
			})
			.join(" ");
		const result = yield* run(["gh", "api", "--hostname", "github.com", "graphql", "-f", `query=query {${query}}`]);
		const data = Option.getOrUndefined(details(result.stdout))?.data;
		batch.forEach((pull, i) => {
			const info = data?.[`r${i}`]?.pullRequest;
			if (!info || info.url.toLowerCase() !== pull.url.toLowerCase()) {
				complete = false;
				return;
			}
			pull.title = info.title;
			if (pull.state !== "QUEUED" || info.state !== "OPEN") pull.state = status(info);
		});
	}
	return complete;
});

export const inspect = Effect.fnUntraced(function* (
	history: readonly Pull[],
	known?: Checkout,
): Effect.fn.Return<Snapshot, never, Commands> {
	const at = known ?? (yield* checkout);
	const { run } = yield* Commands;
	const active: Pull[] = [];
	let stack = false;
	let unavailable = false;
	if (at.branch && at.repository) {
		const view = yield* run(["gh", "stack", "view", "--json"]);
		const parsed = view.code === 0 ? Option.getOrUndefined(stackData(view.stdout)) : undefined;
		// Trunk can be shared by unrelated stacks in different worktrees. Never infer a stack just from its trunk.
		if (parsed?.currentBranch === at.branch && parsed.branches.some((b) => b.name === at.branch)) {
			stack = true;
			for (const { name, pr } of parsed.branches) {
				if (pr)
					active.push({
						url: pr.url,
						state: pr.state,
						title: "",
						branch: name,
						active: true,
						current: name === at.branch,
					});
			}
		} else {
			unavailable = view.code !== 2 && parsed === undefined;
			const list = yield* run([
				"gh",
				"pr",
				"list",
				"--repo",
				`github.com/${at.repository}`,
				"--head",
				at.branch,
				"--state",
				"open",
				"--json",
				"url,state,title,isDraft,isCrossRepository",
			]);
			const matches = list.code === 0 ? Option.getOrUndefined(branchData(list.stdout)) : undefined;
			if (!matches) unavailable = true;
			for (const pr of matches ?? []) {
				if (!pr.isCrossRepository)
					active.push({
						url: pr.url,
						state: status(pr),
						title: pr.title,
						branch: at.branch,
						active: true,
						current: true,
					});
			}
		}
	}
	const seen = new Map<string, Pull>();
	for (const pull of active) seen.set(pull.url.toLowerCase(), pull);
	const earlier: Pull[] = [];
	for (const old of history) {
		const key = old.url.toLowerCase();
		const found = seen.get(key);
		if (found) {
			if (!found.title) found.title = old.title;
			continue;
		}
		const pull = { ...old, active: false, current: false };
		earlier.push(pull);
		seen.set(key, pull);
	}
	const pulls = [...seen.values()];
	const complete = yield* refresh(stack ? pulls : earlier);
	return { ...at, ageMs: 0, stack, unavailable: unavailable || !complete, pulls };
});
