# Worktrees

In the Coding sidebar, open a project’s **… → New worktree session…**. Keep the random two-word branch name or enter
your own, such as `feature/search`. Both scripts are optional. For example, with mise and Worktrunk:

**Setup**

```sh
mise trust
wt hook -y pre-start
```

**Teardown**

```sh
wt hook -y pre-remove
```

Use **Save project defaults** to save without starting, or **Create and open session** to save before setup and
start a session. Defaults are shared on the server for this project and machine. If none exist, the form offers
any setup previously saved in this browser. Review both scripts before starting. Don’t store secrets here.

## Starting

- You need permission to create sessions and **Use** on the machine. Its project folder must be in a Git checkout
  with a commit. It needs `git` (2.31+), `sh`, `mktemp` and a writable parent directory for the checkout.
- Git creates a sibling directory like `repo.wt-a1B2c3D4` on that machine. The new branch starts at the project’s
  `HEAD`, without uncommitted changes. Both scripts run in the new repository root with `sh -e` (10-minute limit).
- Setup must succeed before Pi opens a session. If it fails, edit and retry in the same sheet; the entire script
  runs again in the same checkout. If only session creation failed, retrying skips setup. Closing before session
  creation leaves the checkout unmanaged. Find it with `git worktree list`.
- Each new session gets its own server-side snapshot of the scripts, project, machine, repository, worktree and
  branch. Changing defaults does not change existing sessions. Sessions created before this feature are unmanaged.

## Permanent deletion

Archiving or restoring does nothing to the checkout. On permanent session deletion, Pi’s `SessionRemoved` hook
runs the saved teardown, then `git worktree remove --force`. The branch stays. A blank teardown skips just
the script, not removal. The plugin checks the original repository, path, branch and per-checkout marker before
teardown and again before removal.

**Deletion and retries discard uncommitted changes and untracked files.** Commit anything you want to keep first.
A Git worktree lock still prevents removal. Write teardown scripts to tolerate a retry after interruption.

If cleanup fails, session deletion can finish. Open **New worktree session…** on the original project and machine
to find the path and **Retry cleanup**. If teardown was recorded as complete, retry only
removes the checkout. The creator must still have **Use** on the original machine. If the project is gone, or the
plugin was disabled when the session was deleted, check `git worktree list` and clean up manually.
