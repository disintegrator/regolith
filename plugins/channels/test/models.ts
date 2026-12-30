// Pi's own test model with what it lacks for teams: an answer cut off at the output limit, one of thinking alone, and
// the summary a compaction asks for. A copy of its plugin with these added, for Pi loads one under that name alone.
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after } from "node:test";
import { TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";

/** A script's answer the model is cut off in. */
export const cutOff = (text: string) => `\u0001cut ${text}`;
/** A script's answer that thinks and says nothing. */
export const THINKS = "\u0001thinks";
/** What a compaction leaves of what came before it, and how many answers that were. */
export const SUMMARY = "Summary of";

export async function models(): Promise<string> {
	const folder = await mkdtemp(join(tmpdir(), "channels-models-"));
	after(() => rm(folder, { recursive: true, force: true }));
	const copy = join(folder, basename(TEST_MODEL_PROVIDER));
	await cp(TEST_MODEL_PROVIDER, copy, { recursive: true });
	const file = join(copy, "worker.ts");
	let code = await readFile(file, "utf8");
	const replace = (from: string, to: string) => {
		assert.equal(code.split(from).length, 2, `Pi's test model has changed: ${from}`);
		code = code.replace(from, () => to);
	};
	replace(
		`			const answered = context.messages.filter(({ role }) => role === "assistant").length;
`,
		`			const all = JSON.stringify(context);
			if (all.includes("ONLY output the structured summary")) {
				const before = Number(/${SUMMARY} (\\d+)/.exec(all)?.[1] ?? 0);
				const answers = all.split("[Assistant]: ").length + all.split("[Assistant tool calls]: ").length - 2;
				faux.setResponses([fauxAssistantMessage("${SUMMARY} " + (before + answers) + " answers.")]);
				return faux.provider.streamSimple(model, context, options);
			}
			const answered =
				Number(/${SUMMARY} (\\d+)/.exec(all)?.[1] ?? 0) +
				context.messages.filter(({ role }) => role === "assistant").length;
`,
	);
	replace(
		`function answerOf(answer: string) {
`,
		`function answerOf(answer: string) {
	if (answer.startsWith("\\u0001cut ")) return fauxAssistantMessage(answer.slice(5), { stopReason: "length" });
	if (answer === "\\u0001thinks") return fauxAssistantMessage([{ type: "thinking", thinking: "Hm." }]);
`,
	);
	await writeFile(file, code);
	return copy;
}
