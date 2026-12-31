// The page's end of the talk with Raven's page in its frame. What comes from there is untrusted: it may be anything a
// message can carry, and only what is asked for by a name below is passed on.
import { checkValue, int, obj, oneOf, opt, type Static, str, unknown } from "@earendil-works/pi-roam/v1";
import type { Font, Look } from "./look.ts";

const VERSION = 1;
const Ready = obj({ kind: oneOf("raven.ready"), version: int({ min: VERSION, max: VERSION }) });
const Load = obj({ kind: oneOf("raven.load"), version: int({ min: VERSION, max: VERSION }) });

export const FrameMethod = oneOf("open", "rpc", "prepare");
export type FrameMethod = Static<typeof FrameMethod>;
const Request = obj({ id: int({ min: 1 }), method: str({ max: 64 }), input: opt(unknown()) });
type Request = Static<typeof Request>;

/** In bytes: a bigger input is refused. Pi's own connection takes no message of over 1 MiB. */
const INPUT_MAX = 512 * 1024;
const AT_ONCE = 64;

/** Why an ask is refused here, in words for the person. */
export type Refusals = (why: "unknownAsk" | "tooBig" | "tooMany") => string;
export type Answer = (method: FrameMethod, input: unknown) => Promise<unknown>;

/** Whether `event` comes from the page in `frame`. */
const isFrom = (event: MessageEvent, frame: HTMLIFrameElement | null): boolean =>
	event.source !== null &&
	event.source === frame?.contentWindow &&
	// An origin of its own: a document that isn't sandboxed is not the one put there.
	event.origin === "null";

/** Whether `event` is the page in `frame` saying that it listens. */
export const saysReady = (event: MessageEvent, frame: HTMLIFrameElement | null): boolean =>
	isFrom(event, frame) && checkValue(Ready, event.data) === undefined;

/**
 * Where the empty page in `frame` takes the page it is to become, if `event` is it asking: one message, a text, which it
 * writes in its own place, still in the sandbox.
 */
export function asksForPage(event: MessageEvent, frame: HTMLIFrameElement | null): MessagePort | undefined {
	return isFrom(event, frame) && checkValue(Load, event.data) === undefined && event.ports.length === 1
		? event.ports[0]
		: undefined;
}

/** What the page in the frame is told unasked. A Raven that knows nothing of it takes no notice. */
export type Link = {
	readonly dress: (look: Look) => void;
	/** Its bytes are the frame's from then on. */
	readonly lend: (font: Font) => void;
	readonly close: () => void;
};

/** Connects the page in `frame`: `answer` gives each ask its result, or rejects with words for the person. */
export function connect(frame: HTMLIFrameElement, look: Look | undefined, words: Refusals, answer: Answer): Link {
	const { port1, port2 } = new MessageChannel();
	const link = answerOn(port1, words, answer);
	const hello = { kind: "raven.connect", version: VERSION, ...(look === undefined ? {} : { theme: look }) };
	// An opaque origin has no name to post to. The port is the frame's alone from here on.
	frame.contentWindow?.postMessage(hello, "*", [port2]);
	return link;
}

export function answerOn(port: MessagePort, words: Refusals, answer: Answer): Link {
	let out = 0;
	port.onmessage = ({ data }: MessageEvent) => {
		if (checkValue(Request, data) !== undefined) return;
		const { id, method, input } = data as Request;
		const refuse = (error: string) => port.postMessage({ id, error });
		if (checkValue(FrameMethod, method) !== undefined) return refuse(words("unknownAsk"));
		if (out >= AT_ONCE) return refuse(words("tooMany"));
		const plain = plainOf(input);
		if (plain === undefined) return refuse(words("tooBig"));
		out += 1;
		void answer(method as FrameMethod, plain.value)
			.then(
				(result) => port.postMessage({ id, result }),
				(error: unknown) => refuse(error instanceof Error ? error.message : String(error)),
			)
			.finally(() => {
				out -= 1;
			});
	};
	return {
		dress: (look) => port.postMessage({ kind: "raven.theme", theme: look }),
		lend: ({ family, weight, bytes }) => port.postMessage({ kind: "raven.font", family, weight, bytes }, [bytes]),
		close: () => port.close(),
	};
}

/** `input` as the JSON it stands for: a message may carry more than JSON can. */
function plainOf(input: unknown): { readonly value: unknown } | undefined {
	try {
		const text = JSON.stringify(input ?? {});
		return new TextEncoder().encode(text).byteLength > INPUT_MAX ? undefined : { value: JSON.parse(text) };
	} catch {
		return undefined;
	}
}
