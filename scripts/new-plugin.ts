// Makes plugins/<name>/ from the starter plugin Pi Roam ships (examples/hello), renamed to regolith.<name>.
// `pi-roam plugin new` makes a repository of its own for each plugin; here they share this one.
// Usage: npm run new -- <name> "<description>"
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const starter = join(root, "node_modules/@earendil-works/pi-roam/examples/hello");
const copied = [
	"plugin.json",
	"plugin.ts",
	"contract.ts",
	"server.ts",
	"messages.ts",
	"web.tsx",
	"CHANGELOG.md",
	"test",
];

const [name, description, ...rest] = process.argv.slice(2);
if (name === undefined || !description?.trim() || rest.length > 0 || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name)) {
	console.error('Usage: npm run new -- <kebab-case-name> "<description>"');
	process.exit(1);
}

const words = name.replaceAll("-", " ");
const title = words.charAt(0).toUpperCase() + words.slice(1);
const maker = `${name.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase())}Plugin`;
const folder = join(root, "plugins", name);

await mkdir(folder); // refuses a plugin that is there already
for (const entry of copied) await cp(join(starter, entry), join(folder, entry), { recursive: true });

for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
	if (!entry.isFile()) continue;
	const path = join(entry.parentPath, entry.name);
	const text = await readFile(path, "utf8");
	await writeFile(path, text.replaceAll("acme.hello", `regolith.${name}`).replaceAll("helloPlugin", maker));
}

const manifestPath = join(folder, "plugin.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
await writeFile(manifestPath, `${JSON.stringify({ ...manifest, title, description }, null, "\t")}\n`);
await writeFile(join(folder, "README.md"), `# ${title}\n\n${description}\n`);

console.log(`Made plugins/${name} (regolith.${name}). Next: npm run format, then npm run check.`);
