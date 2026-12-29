import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { authorityOf, linkTo, type Opened } from "../link.ts";
import {
	formatAddress,
	fromStored,
	hasPassword,
	isLoopbackHost,
	LOCAL,
	parseAddress,
	toStored,
	type VsCodeTarget,
} from "../target.ts";

const box: VsCodeTarget = { kind: "ssh", address: { host: "box" } };
const folder = (path: string): Opened => ({ kind: "folder", path });
const file = (path: string, line?: number): Opened => ({ kind: "file", path, line });

/** `link` as VS Code takes it apart (`URI.parse`): each part decoded once, split before decoding. */
function read(link: string | undefined) {
	const [, authority, path, query] = /^vscode:\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?$/.exec(link ?? "") ?? [];
	assert.ok(authority !== undefined && path !== undefined, link);
	return { authority, path: decodeURIComponent(path), query };
}

describe("a folder's link", () => {
	it("is local or remote, and leaves the open window alone", () => {
		assert.equal(linkTo(LOCAL, folder("/home/ann/web")), "vscode://file/home/ann/web/?windowId=_blank");
		assert.equal(
			linkTo(box, folder("/home/ann/web")),
			"vscode://vscode-remote/ssh-remote+box/home/ann/web/?windowId=_blank",
		);
		assert.equal(linkTo(LOCAL, folder("/")), "vscode://file/?windowId=_blank");
	});

	it("comes back whole from awkward names, and nothing in them ends the path", () => {
		for (const name of [
			"a b",
			"a#b",
			"a?windowId=1",
			"100%",
			"%2F",
			"%252F",
			"日本語",
			"🦊",
			"it's (1)!*",
			"a\\b",
			"a&b=c",
			"a:12",
		]) {
			const path = `/srv/${name}/x`;
			assert.deepEqual(read(linkTo(LOCAL, folder(path))), {
				authority: "file",
				path: `${path}/`,
				query: "windowId=_blank",
			});
			assert.equal(read(linkTo(box, folder(path))).path, `/ssh-remote+box${path}/`);
		}
	});

	it("spells Windows paths as VS Code's URLs do", () => {
		assert.equal(linkTo(LOCAL, folder("C:\\my code\\web")), "vscode://file/c:/my%20code/web/?windowId=_blank");
		assert.equal(linkTo(box, folder("D:\\web")), "vscode://vscode-remote/ssh-remote+box/d:/web/?windowId=_blank");
		assert.equal(linkTo(LOCAL, folder("C:\\")), "vscode://file/c:/?windowId=_blank");
		assert.equal(linkTo(LOCAL, folder("\\\\nas\\team\\web")), "vscode://file//nas/team/web/?windowId=_blank");
	});

	it("isn't made for a path VS Code would read otherwise, or no full path", () => {
		assert.equal(linkTo(LOCAL, folder("/a/b:12")), "vscode://file/a/b%3A12/?windowId=_blank");
		assert.equal(linkTo(LOCAL, folder("/a/b:1:c")), undefined);
		assert.equal(linkTo(LOCAL, folder("/a/b::c")), undefined);
		assert.notEqual(linkTo(box, folder("/a/b:1:c")), undefined, "a remote folder is never cut at its colons");
		assert.equal(linkTo(LOCAL, folder("web")), undefined);
		assert.equal(linkTo(LOCAL, folder("/a/\ud800")), undefined);
	});
});

describe("a file's link", () => {
	it("is at its line, in whichever window has its folder", () => {
		assert.equal(linkTo(LOCAL, file("/web/a.ts", 12)), "vscode://file/web/a.ts:12");
		assert.equal(linkTo(box, file("/web/a.ts", 12)), "vscode://vscode-remote/ssh-remote+box/web/a.ts:12");
	});

	it("needs a line on a remote machine to be read as a file", () => {
		assert.equal(linkTo(LOCAL, file("/web/a.ts")), "vscode://file/web/a.ts");
		assert.equal(linkTo(box, file("/web/Makefile")), "vscode://vscode-remote/ssh-remote+box/web/Makefile:1");
	});

	it("keeps awkward names whole", () => {
		assert.equal(linkTo(LOCAL, file("/w/[id] #1?.ts", 3)), "vscode://file/w/%5Bid%5D%20%231%3F.ts:3");
		assert.equal(linkTo(LOCAL, file("C:\\w\\a b.ts", 3)), "vscode://file/c:/w/a%20b.ts:3");
	});

	it("isn't made for a name that ends like a line", () => {
		for (const target of [LOCAL, box])
			for (const path of ["/log/12:30", "/log/a::b", "/log/a:"]) assert.equal(linkTo(target, file(path)), undefined);
	});
});

describe("the authority", () => {
	/** As Remote-SSH reads one back: JSON in hex, else the text. */
	const back = (authority: string): unknown => JSON.parse(Buffer.from(authority, "hex").toString("utf8"));

	it("is a plain lower case host as it is", () => {
		for (const host of ["box", "10.0.0.4", "dev.example.com", "fe80::1"]) assert.equal(authorityOf({ host }), host);
	});

	it("is Remote-SSH's own JSON for a user, a port or upper case", () => {
		assert.equal(authorityOf({ host: "Box" }), "7b22686f73744e616d65223a22426f78227d");
		assert.deepEqual(back(authorityOf({ host: "::1", user: "CORP\\ann", port: 2222 })), {
			hostName: "::1",
			user: "CORP\\ann",
			port: 2222,
		});
	});

	it("never lets a host be read as another one's JSON", () => {
		const hex = authorityOf({ host: "Box" });
		for (const host of [hex, `${hex}-x`, `20${hex}`, hex.replace("7b", "7b0a")])
			assert.deepEqual(back(authorityOf({ host })), { hostName: host });
		assert.equal(authorityOf({ host: "7beta" }), "7beta");
	});

	it("encodes a zone's percent sign once more in the link", () => {
		const link = linkTo({ kind: "ssh", address: { host: "fe80::1%eth0" } }, folder("/a"));
		assert.equal(read(link).path, "/ssh-remote+fe80::1%eth0/a/");
	});
});

describe("an address typed", () => {
	it("is a name, or user@host:port", () => {
		assert.deepEqual(parseAddress(" gh-megatron "), { host: "gh-megatron" });
		assert.deepEqual(parseAddress("ann@box:2222"), { host: "box", user: "ann", port: 2222 });
		assert.deepEqual(parseAddress("ann@corp.com@box"), { host: "box", user: "ann@corp.com" });
		assert.deepEqual(parseAddress("CORP\\ann@box"), { host: "box", user: "CORP\\ann" });
		assert.deepEqual(parseAddress("fe80::1"), { host: "fe80::1" });
		assert.deepEqual(parseAddress("ann@[fe80::1]:22"), { host: "fe80::1", user: "ann", port: 22 });
	});

	it("is refused where ssh or a link would read something else", () => {
		const wrong = ["", " ", "@", "@box", "ann@", "-oProxyCommand=x", "ann@-oProxyCommand=x", "-l@box", "a b", "a\tb"];
		wrong.push(
			"a\u0000",
			"box:0",
			"box:65536",
			"box:",
			"box:x",
			"a/b",
			"a?b",
			"a#b",
			"a;b",
			"$(x)",
			"`x`",
			"a'b",
			'a"b',
		);
		wrong.push("[box]:22", "[fe80::1", "1:2:3:x", "ann\\@box", "ssh box -p 22", "vscode://x");
		for (const text of wrong) assert.equal(parseAddress(text), undefined, JSON.stringify(text));
	});

	it("is no IPv6 address that only looks like one", () => {
		for (const text of [
			"1:2:3",
			"1:2:3:4:5:6:7:8:9",
			"::1::2",
			"fe80:::1",
			"12345::",
			"[1:2:3]:22",
			"::1%",
			"::256.0.0.1",
		])
			assert.equal(parseAddress(text), undefined, text);
		for (const text of ["::", "1:2:3:4:5:6:7:8", "::ffff:10.0.0.1", "fe80::1%eth0", "FE80::A"])
			assert.deepEqual(parseAddress(text), { host: text });
	});

	it("never takes a password, typed or kept", () => {
		for (const text of ["alice:password@box", "alice:@box", ":x@box", "a:b@c@box"]) {
			assert.equal(parseAddress(text), undefined, text);
			assert.equal(hasPassword(text), true);
		}
		for (const text of ["alice@box:22", "box:22", "alice@[::1]:22"]) assert.equal(hasPassword(text), false);
		assert.equal(fromStored({ kind: "ssh", address: { host: "box", user: "alice:password" } }), undefined);
		assert.equal(fromStored({ kind: "ssh", address: { host: "1:2:3" } }), undefined);
	});

	it("names the computer that reads it, however it is spelled", () => {
		const loopback = [
			"localhost",
			"LOCALHOST.",
			"pi.localhost",
			"localhost.localdomain",
			"ip6-localhost",
			"127.0.0.1",
		];
		loopback.push(
			"127.1",
			"127.9.9.9",
			"0x7f.1",
			"0x7f000001",
			"2130706433",
			"0177.0.0.1",
			"127.0.0.1.",
			"0.0.0.0",
			"0",
		);
		loopback.push(
			"::1",
			"[::1]",
			"0:0:0:0:0:0:0:1",
			"::",
			"::1%lo",
			"::ffff:127.0.0.1",
			"::ffff:7f00:1",
			"::127.0.0.1",
		);
		loopback.push("::ffff:0.0.0.0");
		for (const host of loopback) assert.equal(isLoopbackHost(host), true, host);
		const others = [
			"box",
			"web.1",
			"localhost.example.com",
			"notlocalhost",
			"128.0.0.1",
			"10.127.0.1",
			"::2",
			"fe80::1",
		];
		others.push("::ffff:10.0.0.1", "127.example.com", "::1:7f00:1");
		for (const host of others) assert.equal(isLoopbackHost(host), false, host);
	});

	it("reads back as written", () => {
		for (const text of ["box", "ann@box:2222", "fe80::1", "ann@[fe80::1]:22"]) {
			const address = parseAddress(text);
			assert.ok(address !== undefined);
			assert.equal(formatAddress(address), text);
			assert.deepEqual(fromStored(toStored({ kind: "ssh", address })), { kind: "ssh", address });
		}
	});

	it("isn't taken from storage unchecked", () => {
		assert.equal(fromStored({ kind: "ssh", address: { host: "-x" } }), undefined);
		assert.equal(fromStored({ kind: "ssh", address: null }), undefined);
	});
});
