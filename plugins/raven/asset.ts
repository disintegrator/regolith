// Raven's page as bytes, for Pi's page to keep by their hash. Nothing here is shown: the answer is a download of plain
// text, so that an address opened by itself runs nothing.
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { brotliCompress, constants } from "node:zlib";
import type { HttpResponse } from "@earendil-works/pi-roam/v1/server";

const compress = promisify(brotliCompress);
/** Megabytes in some 50 ms, to a third of their size. More would take longer than it saves. */
const QUALITY = 5;

/** The SHA-256, in hex, of the bytes `assetOf` answers with. */
export const hashOf = (html: string): string => createHash("sha256").update(html, "utf8").digest("hex");

/**
 * Whether `html` is made anew for each load, with a nonce for its scripts, as the page of the TypeScript Raven was: its hash
 * then never comes again, and names no bytes that could be fetched after it.
 */
export const isNonced = (html: string): boolean => /'nonce-|<script\b[^<>]*\snonce\s*=/i.test(html);

/** `html`, compressed where the browser takes Brotli (`accepts`, its `Accept-Encoding`). */
export async function assetOf(html: string, accepts: string | null): Promise<HttpResponse> {
	const plain = Buffer.from(html, "utf8");
	const packed = takesBrotli(accepts);
	const bytes = packed
		? await compress(plain, {
				params: {
					[constants.BROTLI_PARAM_QUALITY]: QUALITY,
					[constants.BROTLI_PARAM_SIZE_HINT]: plain.byteLength,
				},
			})
		: plain;
	return {
		kind: "bytes",
		mime: "text/plain; charset=utf-8",
		size: bytes.byteLength,
		read: async (offset, length) => bytes.subarray(offset, offset + length),
		headers: {
			"Content-Security-Policy": "default-src 'none'; sandbox",
			Vary: "Accept-Encoding",
			...(packed ? { "Content-Encoding": "br" } : {}),
		},
	};
}

function takesBrotli(accepts: string | null): boolean {
	return (accepts ?? "").split(",").some((each) => {
		const [name = "", ...rest] = each.split(";").map((part) => part.trim().toLowerCase());
		return name === "br" && !rest.some((part) => /^q=0(\.0*)?$/.test(part));
	});
}
