// A disposable loopback TLS peer. Only the returned transport trusts its temporary certificate.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { TestContext } from "node:test";
import { fixtureTransport } from "../source/transport.ts";

const pem = execFileSync(
	"openssl",
	[
		"req",
		"-newkey",
		"ec",
		"-pkeyopt",
		"ec_paramgen_curve:P-256",
		"-x509",
		"-noenc",
		"-subj",
		"/CN=127.0.0.1",
		"-addext",
		"subjectAltName=IP:127.0.0.1",
		"-days",
		"1",
		"-keyout",
		"-",
		"-out",
		"-",
	],
	{ encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "pipe"] },
);
const cert = pem.slice(pem.indexOf("-----BEGIN CERTIFICATE-----"));
export const token = "fixture-only.1==";
export const revision = "fixture.7";
export async function fixture(t: TestContext, respond: (reply: ServerResponse) => void) {
	const calls: IncomingMessage[] = [];
	const server = createServer({ key: pem, cert }, (req, reply) => {
		calls.push(req);
		reply.setHeader("Content-Type", "application/json");
		reply.setHeader("X-Source-Revision", revision);
		respond(reply);
	});
	t.after(async () => {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const config = { origin: `https://127.0.0.1:${address.port}`, revision, token };
	const transport = fixtureTransport(cert);
	return { config, calls, transport, read: transport(config) };
}
