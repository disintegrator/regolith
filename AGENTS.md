# Notes for agents

Pi Roam plugins, several in one repository: `README.md` has the commands. Read Pi Roam's docs before writing plugin
code, rather than guessing its API: `pi:writing-plugins` first, then the recipe that fits in `pi:recipes`. They are in
the docs tool, and in `node_modules/@earendil-works/pi-roam/docs/`. The built-in plugins are there as source too, in
`plugins/`.

- Make a plugin with `npm run new`, never `pi-roam plugin new` or the `pi__control__plugins__new` tool: those make a
  separate repository and install it.
- Prefer one-word plugin names: a dash becomes `_` in the names of agent tools.
- There is one `package.json`, at the root. Use npm, not bun or pnpm: Pi reads npm's lockfile to tell that
  dependencies are installed. What the running Pi provides (Pi Roam, React, Elanor) never goes in `dependencies`.
- Code that plugins share goes in `shared/` at the root (add it to `include` in `tsconfig.json`), imported by relative
  path. Each plugin gets its own copy, so it can't hold state they share.
- oxlint and oxfmt replace the Biome setup that Pi Roam's docs describe: don't bring Biome back. How they are run is
  said once, in `package.json`'s scripts, which `hk.pkl` calls. Never skip the pre-commit hook: fix what it reports.
- Remove what is left of the starter's counter, its tests included, before calling a plugin done.
- Once a plugin has run in Pi, change its stored data only with a version bump and a migration (`pi:data`).
- `pi-roam plugin check` warns that a `contract.ts` is not in `exports`. Ignore it: these plugins are not published.
- Applying loads every pending edit into the Pi people are using. Run the checks first.
