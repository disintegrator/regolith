// What goes over the pipes of `raven host`: one JSON object per line, each request answered by its id, in any order.
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The longest request `raven host` takes, in bytes. */
export const REQUEST_MAX = 1024 * 1024;
/** The longest answer it gives, in bytes: a big file with its syntax, or a whole review as one page. */
export const ANSWER_MAX = 64 * 1024 * 1024;

const AnswerLine = Schema.fromJsonString(
	Schema.Struct({ id: Schema.Int, result: Schema.optional(Schema.Unknown), error: Schema.optional(Schema.String) }),
);

/** An answer to request `id`: its result, or why there is none. */
export type Answer = { readonly id: number; readonly outcome: Exit.Exit<unknown, string> };

/** A request as its line; none when it is longer than `raven host` takes. */
export function requestLine(id: number, method: string, input: unknown): Option.Option<string> {
	const line = `${JSON.stringify({ id, method, input })}\n`;
	return Buffer.byteLength(line) > REQUEST_MAX ? Option.none() : Option.some(line);
}

/**
 * Reads what the program writes, in whatever pieces it comes. `broken` is called for a line that is no answer, or one
 * longer than `max`: nothing after it can be trusted.
 */
export function answerReader(
	{ answer, broken }: { readonly answer: (answer: Answer) => void; readonly broken: () => void },
	max = ANSWER_MAX,
): (bytes: Uint8Array) => void {
	let pieces: Uint8Array[] = [];
	let size = 0;
	let over = false;
	const fail = () => {
		over = true;
		pieces = [];
		broken();
	};
	const take = (piece: Uint8Array) => {
		pieces.push(piece);
		size += piece.length;
	};
	return (bytes) => {
		let rest = bytes;
		while (!over) {
			const end = rest.indexOf(NEWLINE);
			if (size + (end < 0 ? rest.length : end) > max) return fail();
			if (end < 0) {
				// A copy: the program's side may use the piece's memory again.
				if (rest.length > 0) take(Uint8Array.from(rest));
				return;
			}
			take(rest.subarray(0, end));
			const line = Buffer.concat(pieces).toString("utf8");
			pieces = [];
			size = 0;
			rest = rest.subarray(end + 1);
			const read = Schema.decodeOption(AnswerLine)(line);
			if (Option.isNone(read)) return fail();
			const { id, result, error } = read.value;
			answer({ id, outcome: error === undefined ? Exit.succeed(result ?? null) : Exit.fail(error) });
		}
	};
}

const NEWLINE = 0x0a;
