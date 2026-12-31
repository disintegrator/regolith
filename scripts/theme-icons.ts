// npm run theme:icons. Only the resulting CSS ships with the theme. Keep both icon catalogues and
// the conversion between SVG coordinate systems out of the page.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import svgpath from "svgpath";

const root = join(import.meta.dirname, "..");
const packageText = (specifier: string) => readFileSync(new URL(import.meta.resolve(specifier)), "utf8");

// Pi Roam's /v1/web exports and icons used directly by Elanor controls, by their package names.
const icons = {
	add: "plus",
	apps: "squares-four",
	archive: "archive",
	"arrow-back": "arrow-left",
	"arrow-downward": "arrow-down",
	"arrow-upward": "arrow-up",
	"auto-awesome": "sparkle",
	bolt: "lightning",
	"broken-image": "image-broken",
	build: "wrench",
	"calendar-month": "calendar-blank",
	"call-split": "git-branch",
	"chat-bubble": "chat",
	check: "check",
	"chevron-left": "caret-left",
	"chevron-right": "caret-right",
	close: "x",
	"close-small": "x",
	cloud: "cloud",
	"cloud-off": "cloud-slash",
	"cloud-sync": "arrows-clockwise",
	code: "code",
	compress: "arrows-in-line-vertical",
	computer: "monitor",
	"content-copy": "copy",
	"data-object": "brackets-curly",
	delete: "trash",
	description: "file-text",
	"dock-to-left": "sidebar-simple",
	"dock-to-right": "sidebar-simple",
	download: "download-simple",
	draft: "file",
	draw: "pencil-line",
	edit: "pencil-simple",
	"edit-square": "note-pencil",
	error: "warning-circle",
	"expand-less": "caret-up",
	"expand-more": "caret-down",
	"filter-list": "funnel-simple",
	"fit-screen": "corners-out",
	folder: "folder",
	"folder-open": "folder-open",
	forum: "chats",
	group: "users",
	history: "clock-counter-clockwise",
	home: "house",
	"how-to-vote": "check-square",
	image: "image",
	inbox: "tray",
	info: "info",
	"ink-eraser": "eraser",
	keep: "push-pin",
	"keep-off": "push-pin-slash",
	key: "key",
	keyboard: "keyboard",
	"keyboard-arrow-down": "caret-down",
	"keyboard-arrow-left": "caret-left",
	"keyboard-arrow-right": "caret-right",
	"keyboard-arrow-up": "caret-up",
	"keyboard-command-key": "command",
	lan: "tree-structure",
	layers: "stack",
	link: "link",
	lock: "lock-simple",
	logout: "sign-out",
	memory: "cpu",
	menu: "list",
	"menu-book": "book-open",
	monitoring: "chart-line-up",
	"more-horiz": "dots-three",
	"move-up": "arrow-bend-up-right",
	neurology: "brain",
	"open-in-full": "arrows-out-simple",
	"open-in-new": "arrow-square-out",
	person: "user",
	"person-add": "user-plus",
	"person-remove": "user-minus",
	"plug-connect": "plugs-connected",
	policy: "shield-check",
	public: "globe",
	"published-with-changes": "arrows-counter-clockwise",
	redo: "arrow-arc-right",
	refresh: "arrow-clockwise",
	reply: "arrow-bend-up-left",
	"restart-alt": "arrow-counter-clockwise",
	search: "magnifying-glass",
	settings: "gear",
	"settings-ethernet": "network",
	shapes: "shapes",
	"smart-toy": "robot",
	steps: "list-numbers",
	stop: "stop",
	"stop-circle": "stop-circle",
	"subdirectory-arrow-right": "arrow-elbow-down-right",
	"task-alt": "check-circle",
	terminal: "terminal",
	title: "text-t",
	unarchive: "tray-arrow-up",
	undo: "arrow-arc-left",
	"upload-file": "file-arrow-up",
	"view-agenda": "rows",
	"view-column-2": "columns",
	visibility: "eye",
	"visibility-off": "eye-slash",
	warning: "warning",
	"zoom-in": "magnifying-glass-plus",
	"zoom-out": "magnifying-glass-minus",
};

// Match the entire drawing, never a class name, button position or translated label. Elanor has
// aliases (e.g. ChevronLeft and KeyboardArrowLeft); don't emit two rules for the same path.
const rules = new Map<string, string>();
function add(name: string, box: string, original: string, phosphor: string, marker = "") {
	const svg = packageText(`@phosphor-icons/core/light/${phosphor}-light.svg`);
	const path = /viewBox="0 0 256 256" fill="currentColor"><path d="([a-zA-Z0-9., -]+)"\/><\/svg>/.exec(svg)?.[1];
	if (!path) throw new Error(`Expected one Phosphor Light path for ${phosphor}`);
	const [left, top, width, height] = box.split(" ").map(Number);
	if (left !== 0 || top === undefined || !width || width !== height) throw new Error(`Unexpected viewBox: ${box}`);
	const shape = svgpath(path);
	// DockToLeft has its divider on the right. Keep the two states distinct.
	if (name === "dock-to-left") shape.scale(-1, 1).translate(256, 0);
	const drawing = shape
		.scale(width / 256)
		.translate(0, top)
		.round(3)
		.toString();
	if (!drawing) throw new Error(`Empty drawing for ${name}`);
	const selector = `.phosphor svg${marker}[viewBox="${box}"][fill="currentColor"] > path:only-child[d="${original}"]`;
	const previous = rules.get(selector);
	if (previous !== undefined && previous !== drawing) throw new Error(`Conflicting icons for ${name}`);
	rules.set(selector, drawing);
}

for (const [name, phosphor] of Object.entries(icons)) {
	const source = packageText(`@earendil-works/elanor-icons-react/${name}`);
	const match = /createIcon\("\w+", "([\d -]+)", "([a-zA-Z0-9., -]+)"\)/.exec(source);
	if (!match?.[1] || !match[2]) throw new Error(`Expected an Elanor outline for ${name}`);
	add(name, match[1], match[2], phosphor);
	if (name === "how-to-vote") add(name, match[1], match[2], "git-diff", "[data-raven-icon]");
}

// The sidebar's things switch draws three custom Material layers, not Elanor's LayersIcon.
const layers = readFileSync(
	join(root, "node_modules/@earendil-works/pi-roam/plugins/coding/rail-things-icons.tsx"),
	"utf8",
);
for (const [state, icon] of Object.entries({ none: "diamond", content: "stack-simple", all: "stack" })) {
	const path = new RegExp(`${state}: layers\\(\\s*"([a-zA-Z0-9., -]+)"`).exec(layers)?.[1];
	if (!path) throw new Error(`Missing things switch: ${state}`);
	add(state, "0 -960 960 960", path, icon);
}

// Labels supplies six Material outlines missing from Elanor, including the session menu's tag.
const labels = readFileSync(join(root, "plugins/labels/icons.tsx"), "utf8");
for (const name of ["tag", "star", "flag", "bookmark", "heart", "bug"]) {
	const field = name === "tag" ? "TagIcon =" : `${name}:`;
	const path = new RegExp(`${field} drawn\\(\\s*"([a-zA-Z0-9., -]+)"`).exec(labels)?.[1];
	if (!path) throw new Error(`Missing label icon: ${name}`);
	add(name, "0 0 24 24", path, name);
}

const license = readFileSync(join(root, "node_modules/@phosphor-icons/core/LICENSE"), "utf8");
const css = `/* Generated by npm run theme:icons. See scripts/theme-icons.ts for the icon pairs.
 * Selectors: Google Material Symbols and Icons (Apache-2.0, see NOTICE and LICENSE-APACHE).
 */
/*! Phosphor Light, scaled to each original viewBox.
${license.trim()}
*/
@supports (d: path("M0 0H1")) and (color: light-dark(white, black)) {
	@media not (forced-colors: active) {
${Array.from(rules, ([selector, path]) => `\t\t${selector} {\n\t\t\td: path("${path}");\n\t\t}`).join("\n\n")}
	}
}
`;
writeFileSync(join(root, "plugins/theme/phosphor.module.css"), css);
