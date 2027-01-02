import { checkValue, int, type JsonObject, lit, obj, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, MAKER_NOTE, type SessionObjects } from "@earendil-works/pi-roam/v1/worker/harness";
import * as Schema from "effect/Schema";
import { Investigation, investigation, InvalidInvestigation } from "./investigation.ts";
import { asWorker, publish, Published } from "./worker-reads.ts";

const Example = obj({ example: lit(true) });
const Parameters = union([Example, Investigation]);
const Result = union([
	Example,
	Published,
	obj({ valid: lit(false), reason: str() }),
	obj({ valid: lit(true), panels: int(), notes: int(), bytes: int() }),
]);

// The nested tool card needs only a locator. Never attach raw frames, notes or
// arguments to the subject, including on errors or an unreadable receipt.
function card(value: unknown): JsonObject {
	if (value && typeof value === "object") {
		if ("example" in value && value.example === true) return { example: true };
		if (
			"board" in value &&
			typeof value.board === "string" &&
			"capture" in value &&
			typeof value.capture === "string"
		)
			return { board: value.board, capture: value.capture };
		if ("valid" in value && value.valid === true) return { preview: true };
	}
	return { unavailable: true };
}

export const investigationTool = (here: SessionObjects["here"], approval: string) =>
	defineTool({
		name: "investigation",
		description: `Explain an investigation with linked interactive plots, logs, spans and notes. {example:true} shows a built-in synthetic example without writing. Otherwise give name, UTC ms [from,to), up to 16 regular series (one plot each; stepMs required; one value per bucket, null for gaps; aggregation defaults to last), ordered logs and/or spans (parents first), and up to 32 notes. A note at a timestamp highlights one step unless to is given; row or span references a record ID. 512 KiB max. Mark partial evidence truncated:true. Dry run by default: validates offline, returns counts. Set approved:true ONLY after a person explicitly approves publishing this exact redacted snapshot and annotations to all current session board readers. ${approval} Tool calls may appear in transcripts. Never include secrets, endpoints or unredacted identifiers. Returns board and capture. If unreadable or interrupted, inspect; do not retry. ${MAKER_NOTE}`,
		parameters: Parameters,
		structuredOutputSchema: Result,
		replay: "unsafe",
		subject: (_args, outcome) => card(outcome?.structuredOutput),
		execute: async (input, api, context) => {
			const respond = async (result: Static<typeof Result>) => {
				const details = card(result);
				// Publication may have committed. A progress update must never lose its receipt.
				await api.details(details, context).catch(() => {});
				return { ...answered(result), details };
			};
			if (checkValue(Parameters, input) !== undefined)
				return respond({ valid: false, reason: "Use only {example:true} or a bounded snapshot." });
			if ("example" in input) return respond({ example: true });
			let publication;
			try {
				publication = investigation(input);
			} catch (error) {
				return respond({
					valid: false,
					reason: Schema.is(InvalidInvestigation)(error) ? error.message : "Check the snapshot and notes.",
				});
			}
			if (input.approved !== true)
				return respond({
					valid: true,
					panels: publication.definition.panels.length,
					notes: publication.marks?.length ?? 0,
					bytes: new TextEncoder().encode(JSON.stringify(publication)).length,
				});
			const receipt = await chord(
				(ctx) => asWorker(ctx, publish(here, undefined, input.name, { publication })),
				context,
			);
			return respond(receipt);
		},
	});
