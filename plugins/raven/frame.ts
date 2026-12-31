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

const PATH = ravenPlugin.route("frame");
export const FRAME_ROUTE = `GET ${PATH}/:session/:conversation/:machine/:folder` as const;

/** The folder goes as base64url: a proxy may take an encoded slash for a slash. */
export function framePath({ session, conversation, machine, folder }: Where): string {
	const last = Buffer.from(folder, "utf8").toString("base64url");
	return `${PATH}/${[session, conversation, machine, last].map(encodeURIComponent).join("/")}`;
}

/** What `framePath` was made of; `undefined` for an address it never made. */
export function whereOf(params: Readonly<Record<string, string | undefined>>): Where | undefined {
	const { session, conversation, machine, folder = "" } = params;
	const where = { session, conversation, machine, folder: Buffer.from(folder, "base64url").toString("utf8") };
	return checkValue(Where, where) === undefined ? (where as Where) : undefined;
}
