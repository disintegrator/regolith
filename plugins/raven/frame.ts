// Where Raven's page is served from, and what it may do there: run its own code in an origin of its own, and nothing
// else. It reaches no network, no storage and nothing of Pi's; it asks Pi's page over a message port.
import { checkValue } from "@earendil-works/pi-roam/v1";
import { ravenPlugin } from "./plugin.ts";
import { Where } from "./own.ts";

/** On the frame element too, should a proxy drop the header. Its forms are handled by its code and post nowhere. */
export const SANDBOX = "allow-scripts allow-forms";

const CSP = [
	"default-src 'none'",
	// Raven v0.0.13 compiles its bundled WebAssembly in the frame. Don't allow JavaScript eval.
	"script-src 'unsafe-inline' 'wasm-unsafe-eval'",
	"style-src 'unsafe-inline'",
	"img-src data:",
	"font-src data:",
	"base-uri 'none'",
	"form-action 'none'",
	`sandbox ${SANDBOX}`,
].join("; ");

/** `framer`: the origin around Pi's own page, where there is one. */
export function frameHeaders(framer: string | undefined): Readonly<Record<string, string>> {
	if (framer === undefined)
		return { "Content-Security-Policy": `${CSP}; frame-ancestors 'self'`, "X-Frame-Options": "SAMEORIGIN" };
	return { "Content-Security-Policy": `${CSP}; frame-ancestors 'self' ${framer}` };
}

/**
 * What there is an address of, each for one review: Raven's page in the frame, the same page as bytes for Pi's page to
 * keep (`asset.ts`), and the page in the frame that takes it from there (`LOADER`).
 */
export type Part = "frame" | "asset" | "load";

export const routeOf = (part: Part) =>
	`GET ${ravenPlugin.route(part)}/:session/:conversation/:machine/:folder` as const;

/** The folder goes as base64url: a proxy may take an encoded slash for a slash. */
export function pathOf(part: Part, { session, conversation, machine, folder }: Where): string {
	const last = Buffer.from(folder, "utf8").toString("base64url");
	return `${ravenPlugin.route(part)}/${[session, conversation, machine, last].map(encodeURIComponent).join("/")}`;
}

/** What `pathOf` was made of; `undefined` for an address it never made. */
export function whereOf(params: Readonly<Record<string, string | undefined>>): Where | undefined {
	const { session, conversation, machine, folder = "" } = params;
	const where = { session, conversation, machine, folder: Buffer.from(folder, "base64url").toString("utf8") };
	return checkValue(Where, where) === undefined ? (where as Where) : undefined;
}

/**
 * The page at `load`, the same for everyone. It hands Pi's page a port and becomes the page that comes back on it, in
 * the frame's own origin and under its own policy. Not before it has loaded: the frame then tells of two loads, its own
 * and that page's, in this order.
 */
export const LOADER = `<!doctype html>
<meta charset="utf-8">
<title>Raven</title>
<script>
addEventListener("load", () => {
	if (parent === window) return;
	const { port1, port2 } = new MessageChannel();
	port1.onmessage = ({ data }) => {
		if (typeof data !== "string") return;
		port1.close();
		document.open();
		document.write(data);
		document.close();
	};
	parent.postMessage({ kind: "raven.load", version: 1 }, "*", [port2]);
}, { once: true });
</script>
`;
