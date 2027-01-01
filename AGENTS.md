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
- Never mutate `process.env` or its equivalent in Blood, including in tests. Only a program's entrypoint reads the
  environment. Parse and validate configuration there, then pass useful values to the components that need them.
  For disposable Pi apps, `shared/testing.ts` uses a plugin's `test/server-entry.ts` when present.
- Use what Pi Roam offers. If something needs a trick to work (pressing Pi Roam's own buttons from code, hiding what it
  draws, copying its styles by hand), take the simpler design, or ask first.
- oxlint and oxfmt replace the Biome setup that Pi Roam's docs describe: don't bring Biome back. How they are run is
  said once, in `package.json`'s scripts, which `hk.pkl` calls. Never skip the pre-commit hook: fix what it reports.
- Remove what is left of the starter's counter, its tests included, before calling a plugin done.
- Once a plugin has run in Pi, change its stored data only with a version bump and a migration (`pi:data`).
- `pi-roam plugin check` warns that a `contract.ts` is not in `exports`. Ignore it: these plugins are not published.
- Applying loads every pending edit into the Pi people are using. Run the checks first.

# Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.

## Effect in these plugins

Write plugins in Effect. Where this differs from Effect's guide, this wins:

- Import modules, `import * as Effect from "effect/Effect"`, never the root `"effect"` as the guide's examples do: the
  root loads a module that reads `import.meta`, and Pi refuses to build the plugin.
- What a plugin does goes in Effects over a `Context.Service`; Pi's hooks and facets only supply the service and run
  the Effect. `plugins/labels` is the model: `labelling.ts` the Effects, `label-store.ts` the service made of hooks.
- Cross between the two with `shared/roam.ts`, never a bare `Effect.runPromise`: `runRoam(effect, ctx)` where Pi wants a
  promise, `fromRoam((ctx) => …)` for a call of Pi's, `refusal(…)` for an error whose words the person reads and
  `denial(…)` for "you may not". They carry cancellation, and Pi's own errors, across.
- `fromRoam` hands on a plain context, without `.get` or `.principal`. In a server method, close over the method's own
  `ctx` for those, and give the call `fromRoam`'s, so that it can be cancelled.
- `shared/watching.ts` makes a live value of Pi's a `Stream`.
- Contracts, preferences, marks and stored values keep Pi's schemas (`obj`, `str`, …): Pi takes no other. `Schema` is
  for everything else that comes from outside.
- Views stay React, and pure functions stay plain functions. Don't use `effect/ui`.
- A page downloads what its plugin imports. Check the size before adding a large module to a `web.tsx`.
- Tests use `node:test`, not `@effect/vitest`: run the Effect in the test, its services in memory.
- A test that opens the whole app loads the plugin with `pluginRepository("<name>")` (`shared/testing.ts`). From the
  plugin's own folder, `shared/` and `effect` aren't found.
- So a component test of a plugin whose server or worker uses either lies in `page-tests/<name>/`, not in the plugin,
  and names its server in a line at its head: `page-tests/channels/channel.test.tsx` is the model.
- Tests are fast, and a slow one is a fault to look into, in the test or in the product. Raising a limit is never the
  fix. What one takes here: a pure test, a few milliseconds; a server test (`kindServer`), under half a second; a
  component, under 2 seconds; the whole app, 2 to 5, or under 1 on a page that is open already.
  A machine twice overloaded makes that about three times as long.
- Limits sit close to that: `package.json`'s scripts give a test 15 seconds and a component 10. Don't give a test a
  longer one of its own.
- Starting a server and its first page is most of what a whole-app test takes. So the cases of a file share one:
  `sharedPage` in `plugins/channels/test/shared-page.ts` is the model.
- Pictures prove nothing: take them only when `PICTURES` names a folder (`picture` in the same file).
- Wait for the state itself, never for a fixed time, and name the wait (`within("the row", ctx)`; `browser.wait` names
  itself): at the test's limit it says what didn't come. A wait that names nothing, such as a loop of your own, gets a
  limit of a few seconds and a message.
- While working on one test, run its file alone with a short limit, `--test-timeout=5000`. A component test ignores that
  flag: Pi Roam gives each case 2 minutes, unless `PI_ROAM_CASE_MS=5000` stands before the command. Neither ends a file
  that hangs outside a test, so put `timeout 60` before `node`, as the scripts do: they end
  `npm test` after 2 minutes and `npm run test:page` after 1.
- A test that hangs is stopped and looked into, never run again with the same limit to see whether it passes.
- `effect` is in `dependencies`, since plugins bundle it. Add other `@effect/*` packages at the same version.
- oxlint runs through `effect-tsgo`, which has the Effect rules; plain `oxlint` can't read `.oxlintrc.json`. Before
  raising `oxlint`, `oxlint-tsgolint` or `typescript`, check that `@effect/tsgo` supports the version (its README).
