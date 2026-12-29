// Where VS Code finds a machine's files: on the computer it runs on, or over SSH at an address. Pure.
import { checkValue, nullable, obj, oneOf, type Static } from "@earendil-works/pi-roam/v1";
import { SshAddress } from "@earendil-works/pi-roam/v1/ssh";

/** As a browser keeps it: `address` only over SSH, read by the SSH client of the computer VS Code runs on. */
export const StoredTarget = obj({ kind: oneOf("local", "ssh"), address: nullable(SshAddress) });
export type StoredTarget = Static<typeof StoredTarget>;

export type VsCodeTarget = { readonly kind: "local" } | { readonly kind: "ssh"; readonly address: SshAddress };

export const LOCAL: VsCodeTarget = { kind: "local" };

export function toStored(target: VsCodeTarget): StoredTarget {
	return { kind: target.kind, address: target.kind === "ssh" ? target.address : null };
}

/** What was stored, checked again: storage holds whatever any page of this address wrote. */
export function fromStored(stored: StoredTarget | null): VsCodeTarget | undefined {
	if (stored === null) return undefined;
	if (stored.kind === "local") return LOCAL;
	return stored.address !== null && isSafeAddress(stored.address)
		? { kind: "ssh", address: stored.address }
		: undefined;
}

/**
 * A host `ssh` takes as one word. Beyond Pi's own rule for one (no whitespace, control character or leading dash) it
 * leaves out a shell's own characters, which OpenSSH refuses on its command line too, and `/?#`.
 */
const HOST = /^(?!-)[^\s\p{Cc}'"`$\\;&<>|(){}[\]/?#*]+$/u;

/**
 * A user, by the same rule; a Windows domain's (`domain\user`) has a backslash inside it. Never a colon: `user:password`
 * is how a person writes a password there, and it would be kept in the browser and shown in every link.
 */
const USER = /^(?!-)[^\s\p{Cc}'"`$:;&<>|(){}[\]/?#*]*[^\s\p{Cc}'"`$\\:;&<>|(){}[\]/?#*]$/u;

/** An IPv6 address without its zone, and the zone. */
const IPV6_PARTS = /^([0-9a-f:.]+)(?:%[\w.-]+)?$/i;

/** Whether `host` is an IPv6 address, perhaps with a zone (`fe80::1%eth0`). */
function isIpv6(host: string): boolean {
	const address = IPV6_PARTS.exec(host)?.[1];
	return address !== undefined && address.includes(":") && URL.canParse(`http://[${address}]/`);
}

/** Whether an address may go into a link: Pi's rule for one, and the ones above. */
export function isSafeAddress(address: SshAddress): boolean {
	return (
		checkValue(SshAddress, address) === undefined &&
		HOST.test(address.host) &&
		(!address.host.includes(":") || isIpv6(address.host)) &&
		(address.user === undefined || USER.test(address.user)) &&
		address.host.isWellFormed() &&
		(address.user === undefined || address.user.isWellFormed())
	);
}

/**
 * The address `text` spells as `[user@]host[:port]`: a name, an alias or an IP address, IPv6 in brackets where a port
 * follows. The last `@` ends the user, as Remote-SSH reads it (`user@domain@host`). `undefined` for anything else.
 */
export function parseAddress(text: string): SshAddress | undefined {
	const typed = text.trim();
	const at = typed.lastIndexOf("@");
	const user = at === -1 ? undefined : typed.slice(0, at);
	const place = typed.slice(at + 1);
	const bracketed = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(place);
	if (bracketed !== null && !isIpv6(bracketed[1] ?? "")) return undefined;
	const [, host, port] =
		bracketed ?? (isIpv6(place) ? [place, place] : (/^([^:]+)(?::(\d{1,5}))?$/.exec(place) ?? []));
	if (host === undefined) return undefined;
	const address: SshAddress = {
		host,
		...(user === undefined ? {} : { user }),
		...(port === undefined ? {} : { port: Number(port) }),
	};
	return isSafeAddress(address) ? address : undefined;
}

/** `address` as `parseAddress` reads it back. */
export function formatAddress({ host, user, port }: SshAddress): string {
	const place = port === undefined ? host : `${host.includes(":") ? `[${host}]` : host}:${port}`;
	return user === undefined ? place : `${user}@${place}`;
}

/** Whether `text` has a password in its user, as in a URL (`user:password@host`): the words for it say to leave it out. */
export function hasPassword(text: string): boolean {
	const at = text.lastIndexOf("@");
	return at !== -1 && text.slice(0, at).includes(":");
}

/** The names a system's own hosts file gives itself. */
const LOOPBACK_NAME = /^(?:.+\.)?localhost$|^localhost[46]?(?:\.localdomain[46]?)?$|^ip6-(?:localhost|loopback)$/;

/** IPv6's own loopback and unspecified addresses, and IPv4's written in IPv6, as `spelled` spells them. */
const LOOPBACK_IPV6 = /^\[::(?:1|(?:ffff:)?7f[0-9a-f]{2}:[0-9a-f]{1,4}|ffff:0:0)?\]$/;

/** Whether `host` names the computer that reads it, so it means another one on another computer. */
export function isLoopbackHost(host: string): boolean {
	const bare = host
		.toLowerCase()
		.replace(/^\[|\]$/g, "")
		.replace(/\.$/, "");
	if (LOOPBACK_NAME.test(bare)) return true;
	const address = spelled(bare);
	return address === "0.0.0.0" || /^127\.\d+\.\d+\.\d+$/.test(address) || LOOPBACK_IPV6.test(address);
}

/**
 * An IP address in its one spelling, as URLs have it: `127.1`, `0x7f000001` and `2130706433` are all `127.0.0.1` to the
 * system's resolver too, and `0:0::1` is `[::1]`. A name stays a name.
 */
function spelled(host: string): string {
	const url = `http://${isIpv6(host) ? `[${host.replace(/%.*$/, "")}]` : host}/`;
	// A name that ends in a number (an alias, `web.1`) is no URL's host.
	return URL.canParse(url) ? new URL(url).hostname : host;
}
