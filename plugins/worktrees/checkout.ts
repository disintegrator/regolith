import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { refusal, type RoamError } from "../../shared/roam.ts";

export class Shell extends Context.Service<
	Shell,
	{
		run: (folder: string, args: readonly string[]) => Effect.Effect<string, RoamError>;
	}
>()("regolith.worktrees/Shell") {}

export type Checkout = { repository: string; folder: string; branch: string; marker: string };
// The marker lives in Git's per-worktree administrative directory, outside the checkout.
const ADD = `
root=$(git rev-parse --show-toplevel)
branch=$1
case "$branch" in -*) echo 'Branch cannot start with -' >&2; exit 1;; esac
git check-ref-format "refs/heads/$branch" || { echo 'Invalid Git branch name' >&2; exit 1; }
folder=$(mktemp -d "$root.wt-XXXXXXXX")
if ! git worktree add -b "$branch" -- "$folder" HEAD >&2; then
 rmdir "$folder" 2>/dev/null || echo "Check $folder" >&2
 exit 1
fi
admin=$(git -C "$folder" rev-parse --absolute-git-dir)
printf '%s' "$2" > "$admin/regolith-worktree"
printf '%s\\n%s' "$root" "$folder"`;

export const create = Effect.fnUntraced(function* (folder: string, branch: string, marker: string) {
	const shell = yield* Shell;
	const output = yield* shell.run(folder, ["sh", "-ec", ADD, "worktrees", branch, marker]);
	const [repository, path, ...extra] = output.split("\n");
	if (!repository?.startsWith("/") || !path?.startsWith(`${repository}.wt-`) || extra.length || output.includes("\r"))
		return yield* refusal("Check git worktree list: unexpected worktree path.");
	return { repository, folder: path, branch, marker };
});

// A path alone isn't proof of ownership. Check again after the script before removing anything.
const CHECK = `
if [ ! -e "$1" ] && [ ! -L "$1" ]; then
 trees=$(git worktree list --porcelain)
 if printf '%s\\n' "$trees" | grep -Fx "worktree $1" >/dev/null; then
  echo "Worktree directory missing but still registered: $1" >&2
  exit 1
 fi
 printf missing; exit 0
fi
test ! -L "$1"
test -f "$1/.git"
test "$(git -C "$1" rev-parse --show-toplevel)" = "$1"
common=$(git rev-parse --path-format=absolute --git-common-dir)
test "$(git -C "$1" rev-parse --path-format=absolute --git-common-dir)" = "$common"
admin=$(git -C "$1" rev-parse --absolute-git-dir)
test "$admin" != "$common"
test "$(cat "$admin/regolith-worktree")" = "$2"
test "$(git -C "$1" symbolic-ref HEAD)" = "refs/heads/$3"
`;
export const verify = Effect.fnUntraced(function* (tree: Checkout, remove = false) {
	const shell = yield* Shell;
	const command = remove ? `${CHECK}git worktree remove --force -- "$1"` : CHECK;
	const answer = yield* shell.run(tree.repository, [
		"sh",
		"-ec",
		command,
		"worktrees",
		tree.folder,
		tree.marker,
		tree.branch,
	]);
	return answer !== "missing";
});
export const script = Effect.fnUntraced(function* (tree: Checkout, text: string) {
	if (!text.trim()) return;
	const shell = yield* Shell;
	yield* shell.run(tree.folder, ["sh", "-ec", text]);
});

// The script and Git removal are separate retry points. A single --force discards changes but respects Git worktree locks.
export const cleanup = Effect.fnUntraced(function* (
	tree: Checkout & { teardown: string; tornDown: boolean },
	checkpoint: Effect.Effect<null, RoamError>,
) {
	if (!tree.tornDown) {
		if (!(yield* verify(tree))) return;
		yield* script(tree, tree.teardown);
		yield* checkpoint;
	}
	yield* verify(tree, true);
});
