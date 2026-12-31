# Bearing

Look below the session composer to see the working folder, branch (or detached commit) and whether the checkout is
its repository's main worktree or a linked one. At the root of a linked checkout the first name identifies the main
worktree and the linked label identifies this checkout. Press the location for the machine, full paths, branch and
commit, copy buttons and **Refresh**. The folder follows the conversation, not a `cd` inside an individual command.

One PR links straight to GitHub. **N PRs** opens the list, with the current stack in merge order, the checked-out
layer marked, then earlier PRs. No PRs means no link. A **!** means the reading failed or may be incomplete.

## Discovery

- The session's machine needs Git (2.36 or later), authenticated `gh` and the `github/gh-stack` extension for stack
  discovery. Bearing recognizes GitHub.com HTTPS and SSH remotes. It prefers `remote.pushDefault`, then `origin`.
- `gh stack view --json` identifies the layers of the current branch's stack, not other stacks sharing its trunk or
  worktrees. Outside a stack Bearing looks for open PRs from that branch in the same repository. It does not attribute
  matching branch names from other forks. It reads GitHub for titles, drafts and state; it never syncs or checks out.
- While the composer is visible, Bearing checks Git every seven seconds and caches PR results for a minute unless the
  branch, repository or history changes. **Refresh** skips the cache. A PR or branch that disappears between readings
  may not be seen. There is no transcript scan or retrospective import.
- Discovered PR links, titles, branches and states stay with the session on that machine, across conversations,
  reloads, merges, worktree moves and local pruning. Permanent session removal deletes them. Inspection requires
  Send on the session, Use on that machine and access for the session's agents. History does not cross machines.
