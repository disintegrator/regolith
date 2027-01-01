# Regolith

[Pi Roam](https://pi.dev) plugins for my agent workflows, and my customisations of Pi Roam.

Each folder in `plugins/` is one plugin, named `regolith.<folder>`. Pi loads the repository as one source, and each
plugin can be turned on and off by itself.

[Bearing](plugins/bearing/README.md) shows the working directory, Git worktree, branch and GitHub pull requests below
session composers. It follows `gh stack` and remembers discovered PRs across checkouts.

[Pet](plugins/pet/README.md) lets you raise a tiny sprout creature in a pocket garden. Feed it, play with it, wash it
and tuck it in as it grows from seedling to bloom.

[Raven](plugins/raven/README.md) brings guided code review into a session pane. It needs a `raven` binary with
`raven host` on the machine where the conversation works, not an MCP server.

[Regolith theme](plugins/theme/README.md) gives Pi Roam Paseo’s light and pure-black palettes. It follows the existing
System, Light or Dark choice in Preferences.

[Strata](plugins/strata/README.md) brings metrics, traces and logs together on a shared investigation board. Explore a
local synthetic dashboard or a supplied snapshot, then mark frozen evidence and discuss it with people and agents.

[Worktrees](plugins/worktrees/README.md) starts project sessions on new Git branches in separate checkouts, with
optional setup and teardown scripts per project. Permanent session deletion cleans up the worktree.

The plugins are written in [Effect](https://effect.website). `shared/roam.ts` is the bridge between it and Pi Roam.

## Set up

```sh
mise install                    # Node and hk
npm install --ignore-scripts
hk install --mise               # the pre-commit hook
```

## Add a plugin

```sh
npm run new -- <name> "<what it does>"
```

This makes `plugins/<name>/` from Pi Roam's starter plugin, a counter with a view and tests, to be replaced with the
real thing.

## Check

```sh
npm run lint:fix    # oxlint, with Effect's rules
npm run format      # oxfmt
npm run check       # TypeScript, oxlint, oxfmt and Pi Roam's own plugin rules
npm test            # server tests, and tests of the whole app in Chrome or Chromium
npm run test:page   # component tests, in Chrome or Chromium
```

A plugin's tests are in its `test/`. Component tests of a plugin that needs `shared/` or `effect` on its server are in
`page-tests/<name>/`. Disposable Strata apps use a dedicated test entrypoint with the pilot disabled. The server suite runs at most eight files in parallel to keep whole-app browser starts from starving one another. Strata's disposable TLS fixture uses `openssl`; see [the local pilot checks](plugins/strata/source/README.md#verify-without-a-real-source) for the Linux operator tests.

Pictures of channels, for a person to look at, are taken only when asked for:

```sh
PICTURES=/tmp/channels npm test
```

On commit, [hk](https://hk.jdx.dev) runs the `lint:fix` and `format` scripts on the staged files and stages what they
fix. `hk check --all` and `hk fix --all` run the same steps by hand.

## Run it in Pi

Install the repository as a source:

```sh
pi-roam plugin install "$PWD"
```

After that, `pi-roam apply` (or Apply on the Plugins page) loads each change.
