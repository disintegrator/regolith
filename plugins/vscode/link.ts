// The `vscode://` links. Pure. What is built here follows VS Code's own reading of one (`getWindowOpenableFromProtocolUrl`
// and `doResolveRemoteOpenable` in its sources) and Remote-SSH's of its authority; the README has what that comes to.
import { pathParts } from "@earendil-works/pi-roam/v1";
import type { SshAddress } from "@earendil-works/pi-roam/v1/ssh";
import type { VsCodeTarget } from "./target.ts";

/** What to open: a folder, or a file at a line (1-based) where one is known. */
export type Opened =
	| { readonly kind: "folder"; readonly path: string }
	| { readonly kind: "file"; readonly path: string; readonly line?: number | undefined };

/** The link that opens `opened` from the computer it is followed on; `undefined` for a path no link can name. */
export function linkTo(target: VsCodeTarget, opened: Opened): string | undefined {
	const path = urlPath(opened.path);
	if (path === undefined) return undefined;
	const remote = target.kind === "ssh";
	const base = remote ? `vscode://vscode-remote/ssh-remote+${encoded(authorityOf(target.address))}` : "vscode://file";
	if (opened.kind === "folder") {
		if (!remote && holdsLine(`${opened.path}/`)) return undefined;
		// The slash keeps a folder named `a:12` from being read as a file at line 12. `windowId` leaves the window the
		// person is in alone; a window that has the folder open already is still the one shown.
		return `${base}${path.endsWith("/") ? path : `${path}/`}?windowId=_blank`;
	}
	if (holdsLine(opened.path)) return undefined;
	// A remote path is a folder unless a line follows it. No `windowId` here: it would open the file in an empty window,
	// where without it VS Code picks the window that has the file's folder open.
	const line = opened.line ?? (remote ? 1 : undefined);
	return `${base}${path}${line === undefined ? "" : `:${line}`}`;
}

/**
 * A host that starts as an object of JSON does in hex (`{"`, white space between). Remote-SSH tries that reading first,
 * on as much of a host as is hex, and would connect to the host written inside.
 */
const READS_AS_JSON = /^(?:20|09|0a|0d)*7b(?:20|09|0a|0d)*22/i;

/**
 * The part of the authority after `ssh-remote+`, exactly as Remote-SSH writes it: a plain lower case host as it is, and
 * anything more as JSON in hex. A window's identity is this text, so another spelling of the same host would miss the
 * window that is open; and VS Code treats an authority as lower case, which would break an upper case name.
 */
export function authorityOf({ host, user, port }: SshAddress): string {
	const plain = user === undefined && port === undefined && host === host.toLowerCase() && !/[/\\+]/.test(host);
	if (plain && !READS_AS_JSON.test(host)) return host;
	const json = JSON.stringify({
		hostName: host,
		...(user === undefined ? {} : { user }),
		...(port === undefined ? {} : { port }),
	});
	return Array.from(new TextEncoder().encode(json), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Full path `path` as a link's: `/a/b`, `/c:/a/b` for a Windows drive, `//server/share/a` for a share. */
function urlPath(path: string): string | undefined {
	const parts = pathParts(path);
	// A lone surrogate (a name that is no Unicode) has no percent-encoding.
	if (parts === undefined || !path.isWellFormed()) return undefined;
	const names = parts.names.map(encoded).join("/");
	if (parts.rules.system === "posix") return `/${names}`;
	const drive = /^([a-z]):/i.exec(parts.root);
	if (drive !== null) return `/${drive[1]?.toLowerCase()}:/${names}`;
	const share = parts.root.split("\\").filter((name) => name !== "");
	return `//${[...share.map(encoded), ...(names === "" ? [] : [names])].join("/")}`;
}

/**
 * Whether VS Code would take part of `path` for a line: it cuts one at its colons and drops each piece that is a number,
 * an empty one too (`Number("")` is 0), wherever it stands.
 */
function holdsLine(path: string): boolean {
	return path
		.split(":")
		.slice(1)
		.some((piece) => !Number.isNaN(Number(piece)));
}

/** `text` percent-encoded whole, with what `encodeURIComponent` leaves although a shell or a chat would trip over it. */
function encoded(text: string): string {
	return encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}
