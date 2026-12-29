# Regolith

[Pi Roam](https://pi.dev) plugins for my agent workflows, and my customisations of Pi Roam.

Each folder in `plugins/` is one plugin, named `regolith.<folder>`. Pi loads the repository as one source, and each
plugin can be turned on and off by itself.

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
npm run check       # TypeScript, oxlint, oxfmt and Pi Roam's own plugin rules; fails while there are no plugins
npm test            # server tests
npm run test:page   # view tests, in Chrome or Chromium
```

On commit, [hk](https://hk.jdx.dev) runs the `lint:fix` and `format` scripts on the staged files and stages what they
fix. `hk check --all` and `hk fix --all` run the same steps by hand.

## Run it in Pi

Once there is a first plugin, install the repository as a source:

```sh
pi-roam plugin install "$PWD"
```

After that, `pi-roam apply` (or Apply on the Plugins page) loads each change.
