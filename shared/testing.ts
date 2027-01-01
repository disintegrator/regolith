// What this repository's tests share.
import { constants } from "node:fs";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import * as Schema from "effect/Schema";

const repository = join(import.meta.dirname, "..");

const Lockfile = Schema.fromJsonString(
	Schema.Struct({
		packages: Schema.Record(
			Schema.String,
			Schema.Struct({ dev: Schema.optionalKey(Schema.Boolean), peer: Schema.optionalKey(Schema.Boolean) }),
		),
	}),
);

/**
 * A folder to load the plugin `plugins/<name>` from, for a test's `plugins`, gone after the file's tests. It is this
 * repository with that plugin alone, as Pi loads it: the plugin's own folder would lack `shared/` and the packages of
 * `package.json`. It is a copy because Pi Roam itself is in this repository's `node_modules`, where a build takes the
 * contracts it copies from Pi Roam for files a plugin may not reach; a running Pi has it elsewhere.
 */
export async function pluginRepository(name: string): Promise<string> {
	const folder = await mkdtemp(join(tmpdir(), "regolith-"));
	after(() => rm(folder, { recursive: true, force: true }));
	const lockfile = await readFile(join(repository, "package-lock.json"), "utf8");
	// The packages plugins bundle, by folder: neither the tools nor what the running Pi provides. "" is the repository.
	const packages = Object.entries(Schema.decodeSync(Lockfile)(lockfile).packages)
		.filter(([path, { dev, peer }]) => path !== "" && dev !== true && peer !== true)
		.map(([path]) => path);
	for (const entry of ["package.json", "package-lock.json", "shared", join("plugins", name), ...packages])
		await cp(join(repository, entry), join(folder, entry), { recursive: true, mode: constants.COPYFILE_FICLONE });
	// A disposable app can inject its own server configuration without reading or changing the host environment.
	const plugin = join(folder, "plugins", name);
	if ((await readdir(join(plugin, "test"))).includes("server-entry.ts"))
		await writeFile(join(plugin, "server.ts"), 'export { default } from "./test/server-entry.ts";\n');
	return folder;
}

/**
 * What the server of `<name>`'s component tests starts with: the plugin, loaded as `pluginRepository` does. A component
 * test in the plugin's own folder would load it from there, so it lies in `page-tests/<name>/` and names, in its line
 * `// roam-test: server page-tests/<name>/server.ts`, a module that exports this as `server`.
 */
export async function componentServer(name: string) {
	const folder = await pluginRepository(name);
	return () => Promise.resolve({ options: { plugins: [folder] } });
}
