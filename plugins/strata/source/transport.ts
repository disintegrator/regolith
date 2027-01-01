// Server only. The grant supplies one reviewed origin, revision and credential, never a URL from a board.
import { hasSubscribers } from "node:diagnostics_channel";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { debuglog } from "node:util";
import * as Schema from "effect/Schema";
import type { Interval } from "../model.ts";
import { readAggregate, type StreamTransport } from "./aggregate.ts";
import { endpoint, limits } from "./limits.ts";

export function validOrigin(origin: string): boolean {
	if (typeof origin !== "string" || origin.length > 512 || !origin.startsWith("https://")) return false;
	const url = URL.parse(origin);
	return url !== null && url.origin === origin && url.port !== "0";
}

const Config = Schema.Struct({
	origin: Schema.String.check(Schema.makeFilter(validOrigin)),
	revision: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_.:-]{1,96}$/)),
	token: Schema.String.check(Schema.isMaxLength(4096), Schema.isPattern(/^[a-zA-Z0-9._~+/-]+=*$/)),
});
const decodeConfig = Schema.decodeUnknownSync(Config, { onExcessProperty: "error" });

function acceptable(reply: IncomingMessage, revision: string) {
	const headers = reply.headersDistinct;
	const length = headers["content-length"];
	const transfer = headers["transfer-encoding"];
	return (
		reply.statusCode === 200 &&
		headers["x-source-revision"]?.length === 1 &&
		headers["x-source-revision"][0] === revision &&
		headers["content-type"]?.length === 1 &&
		/^application\/json(?:;\s*charset=utf-8)?$/i.test(headers["content-type"][0]!) &&
		headers["content-encoding"] === undefined &&
		headers.trailer === undefined &&
		(transfer === undefined
			? length?.length === 1 && Number(length[0]) <= limits.bytes
			: length === undefined && transfer.length === 1 && transfer[0] === "chunked")
	);
}

// Do not hand credentials or payloads to an active HTTP tracer. The host process itself must be trusted.
function tracing() {
	return (
		["http", "https", "stream", "net", "tls"].some((channel) => debuglog(channel).enabled) ||
		[
			"http.client.request.created",
			"http.client.request.start",
			"http.client.request.error",
			"http.client.response.finish",
		].some((channel) => hasSubscribers(channel))
	);
}

/** A fresh, direct TLS connection. No global proxy agent, automatic redirects, decompression or retries. */
function transport({ origin, revision, token }: typeof Config.Type, ca?: string): StreamTransport {
	return {
		stream({ from, to }, signal, accept) {
			return new Promise<void>((resolve, reject) => {
				// Node's HTTP debug output can include request options. Refuse before constructing the request.
				if (tracing()) throw new Error("Unsafe diagnostics");
				const call = request(`${origin}${endpoint.path}?service=sample&region=all&from=${from}&to=${to}`, {
					method: endpoint.method,
					agent: false,
					ca,
					rejectUnauthorized: true,
					signal,
					maxHeaderSize: 4096,
					headers: {
						Accept: "application/json",
						"Accept-Encoding": "identity",
						Authorization: `Bearer ${token}`,
						"X-Source-Revision": revision,
						Connection: "close",
					},
				});
				// Bound by header bytes, not a header count that silently hides late duplicates.
				call.maxHeadersCount = 0;
				const fail = () => {
					call.destroy();
					reject(new Error("Aggregate unavailable."));
				};
				call.on("error", fail);
				call.on("information", fail);
				call.once("response", (reply) => {
					reply.on("error", fail);
					if (!acceptable(reply, revision)) return fail();
					reply.on("data", (chunk: Buffer) => {
						try {
							accept(chunk);
						} catch {
							fail();
						}
					});
					reply.once("end", () => {
						if (!reply.complete || reply.rawTrailers.length > 0) return fail();
						resolve();
					});
				});
				call.end();
			});
		},
	};
}

function aggregate(config: typeof Config.Type, ca?: string) {
	let source: StreamTransport;
	try {
		const decoded = decodeConfig(config);
		if (ca !== undefined && new URL(decoded.origin).hostname !== "127.0.0.1") throw new Error("Not loopback");
		source = transport(decoded, ca);
	} catch {
		// Schema errors can quote the original input, including the credential.
		throw new Error("Invalid aggregate configuration.");
	}
	return (window: Interval, signal: AbortSignal) => readAggregate(window, signal, source);
}

export function httpsAggregate(config: typeof Config.Type) {
	return aggregate(config);
}

/** Loopback tests only: trust the fixture's CA on this request, never through source configuration. */
export function fixtureTransport(ca: string): typeof httpsAggregate {
	return (config) => aggregate(config, ca);
}
